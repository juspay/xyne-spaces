/**
 * The encryption service signs the client manifest with ECDSA P-256 (SHA-256, r ‖ s). The phone
 * must accept exactly what WebCrypto accepts, high-S signatures included, or encryption cannot be
 * set up. Signatures here are made with Node's WebCrypto.
 */
import { describe, expect, it, jest } from '@jest/globals';
import { webcrypto } from 'node:crypto';

type Verify = (key: Uint8Array, sig: Uint8Array, data: Uint8Array) => Promise<boolean>;
let mockPlatform: { crypto: { verifyP256: Verify } } | null = null;

jest.mock('@xyne/shared', () => ({
  setTransitPlatform: (platform: typeof mockPlatform) => {
    mockPlatform = platform;
  },
}));
jest.mock('@/src/services/MtlsApiService', () => ({
  isMtlsRequestError: () => false,
  mtlsRequestJson: async () => undefined,
}));
jest.mock('@/src/utils/networkConnectivityErrors', () => ({
  isLikelyNetworkErrorFromUnknown: () => false,
}));

import { installMobileTransitPlatform } from '@/src/services/encryption/transitPlatform';

const ORDER = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
const isHighS = (sig: Uint8Array): boolean =>
  BigInt(`0x${Buffer.from(sig.slice(32)).toString('hex')}`) > ORDER / 2n;

async function signer() {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const publicKey = new Uint8Array(await webcrypto.subtle.exportKey('raw', pair.publicKey));
  const sign = async (data: Uint8Array): Promise<Uint8Array> =>
    new Uint8Array(
      await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, data),
    );
  return { publicKey, sign };
}

installMobileTransitPlatform();
const verify = (...args: Parameters<Verify>) => mockPlatform!.crypto.verifyP256(...args);
const text = (value: string): Uint8Array => new TextEncoder().encode(value);

describe('manifest signature check on the phone', () => {
  it('accepts every WebCrypto signature, high-S ones included', async () => {
    const { publicKey, sign } = await signer();
    let highS = 0;
    for (let i = 0; i < 40; i += 1) {
      const data = text(`xyne-client-manifest/v1\n{"version":${i}}`);
      const signature = await sign(data);
      if (isHighS(signature)) highS += 1;
      await expect(verify(publicKey, signature, data)).resolves.toBe(true);
    }
    // 40 signatures without one high-S would mean the case above was never checked.
    expect(highS).toBeGreaterThan(0);
  });

  it('refuses changed data, another key, and malformed input', async () => {
    const { publicKey, sign } = await signer();
    const other = await signer();
    const data = text('xyne-client-manifest/v1\n{"rules":[]}');
    const signature = await sign(data);
    await expect(verify(publicKey, signature, text('xyne-client-manifest/v1\n{}'))).resolves.toBe(
      false,
    );
    await expect(verify(other.publicKey, signature, data)).resolves.toBe(false);
    await expect(verify(publicKey, signature.slice(1), data)).resolves.toBe(false);
    await expect(verify(new Uint8Array(65), signature, data)).resolves.toBe(false);
  });
});
