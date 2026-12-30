import { gcm } from '@noble/ciphers/aes';
import { p256 } from '@noble/curves/nist';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha2';
import { setTransitPlatform } from '@xyne/shared';
import type { TransitCrypto, TransitHttp, TransitResponse } from '@xyne/shared';
import { isLikelyNetworkErrorFromUnknown } from '../../utils/networkConnectivityErrors';
import { isMtlsRequestError, mtlsRequestJson } from '../MtlsApiService';

/**
 * The real crypto (private) asks the host for this; the public stand-in's type does not list it yet,
 * so it is typed here to build against both.
 */
type ManifestVerifier = {
  verifyP256(
    publicKey: Uint8Array<ArrayBuffer>,
    signature: Uint8Array<ArrayBuffer>,
    data: Uint8Array<ArrayBuffer>,
  ): Promise<boolean>;
};

/**
 * React Native has no WebCrypto, so HKDF and AES-GCM run in JS here. The derived AES key is in
 * JS memory; the ECDH private keys stay in the OS key store (see transitKeyStores.ts).
 */
const nobleTransitCrypto: TransitCrypto & ManifestVerifier = {
  deriveKey: async (secret, salt, info) => hkdf(sha256, new Uint8Array(secret), salt, info, 32),
  encrypt: async (key, iv, data, aad) => gcm(key as Uint8Array, iv, aad).encrypt(data),
  decrypt: async (key, iv, data, aad) => gcm(key as Uint8Array, iv, aad).decrypt(data),
  /**
   * The encryption service signs the client manifest (ECDSA P-256 over SHA-256, r ‖ s). Without
   * this the manifest is refused and encryption cannot be set up. Checked as WebCrypto does:
   * the data is hashed here and high-S signatures are accepted.
   */
  verifyP256: async (publicKey, signature, data) => {
    try {
      return p256.verify(signature, sha256(data), publicKey, {
        prehash: false,
        lowS: false,
        format: 'compact',
      });
    } catch {
      // A malformed key or signature is a signature that does not match.
      return false;
    }
  },
};

const toResponse = (status: number, data?: unknown): TransitResponse => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => data,
});

/** JSON error bodies only; a proxy's HTML page or an empty body reads as no body. */
function parseBody(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Transit and manifest calls over the app's mTLS client; the session cookie authenticates them. */
const mobileTransitHttp: TransitHttp = {
  async request(path, { method = 'GET', body } = {}): Promise<TransitResponse> {
    try {
      const data = await mtlsRequestJson<unknown>(path, {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return toResponse(200, data);
    } catch (error) {
      // Keep the error body: a 403 asking for the emailed code carries the challenge in it.
      if (isMtlsRequestError(error))
        return toResponse(error.statusCode, parseBody(error.responseBody));
      // No answer is status 0, so an offline start keeps the saved setup.
      if (isLikelyNetworkErrorFromUnknown(error)) return toResponse(0);
      throw error;
    }
  },
};

export function installMobileTransitPlatform(): void {
  setTransitPlatform({ crypto: nobleTransitCrypto, http: mobileTransitHttp });
}
