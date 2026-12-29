import { describe, expect, it, vi } from 'vitest';
import { deriveFrameKey, encryptFrame, openPacket, toBase64 } from '../frameCrypto';

const secret = 'call-secret';

/** LiveKit's key, derived independently: PBKDF2-SHA256, 100k rounds, its fixed salt, AES-128. */
async function liveKitKey(): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: new TextEncoder().encode('LKFrameEncryptionKey'),
      hash: 'SHA-256',
      iterations: 100_000,
    },
    material,
    128,
  );
  return crypto.subtle.importKey('raw', bits, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** A field of a protobuf message, as the encryption service writes it. */
const field = (n: number, bytes: Uint8Array): Uint8Array =>
  Uint8Array.from([(n << 3) | 2, bytes.length, ...bytes]);

describe('frameCrypto', () => {
  it('seals a frame the way the media service opens it', async () => {
    const opus = Uint8Array.from([0x78, 1, 2, 3, 4, 5]);
    const frame = await encryptFrame(await deriveFrameKey(secret), opus);
    const n = frame.length;
    expect(frame[0]).toBe(0x78); // TOC stays readable
    expect([frame[n - 2], frame[n - 1]]).toEqual([12, 0]);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: frame.subarray(n - 14, n - 2), additionalData: frame.subarray(0, 1) },
      await liveKitKey(),
      frame.subarray(1, n - 14),
    );
    expect(new Uint8Array(plain)).toEqual(opus.subarray(1));
  });

  // The same frame as in apps/media-service/src/crypto/tests.rs: both sides of the wire agree on it.
  it('makes the frame the media service is tested with', async () => {
    const random = vi.spyOn(crypto, 'getRandomValues').mockImplementation(array => {
      (array as unknown as Uint8Array).set([...Array(12).keys()]);
      return array;
    });
    const frame = await encryptFrame(
      await deriveFrameKey(secret),
      Uint8Array.from([0x78, 1, 2, 3, 4, 5]),
    );
    random.mockRestore();
    expect([...frame].map(b => b.toString(16).padStart(2, '0')).join('')).toBe(
      '782b0d20af70efa9102f064012a12ec434185dd786d3000102030405060708090a0b0c00',
    );
  });

  it('never reuses an iv', async () => {
    const key = await deriveFrameKey(secret);
    const opus = Uint8Array.from([0x78, 1]);
    const [a, b] = await Promise.all([encryptFrame(key, opus), encryptFrame(key, opus)]);
    expect(a.subarray(-14, -2)).not.toEqual(b.subarray(-14, -2));
  });

  it('opens a caption packet sealed for the room', async () => {
    const entry = new TextEncoder().encode('{"text":"hi"}');
    const message = field(
      1,
      Uint8Array.from([
        ...field(2, entry),
        ...field(4, new TextEncoder().encode('transcriptions')),
      ]),
    );
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const value = new Uint8Array(
      await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await liveKitKey(), message),
    );
    const packet = { iv: toBase64(iv), value: toBase64(value) };

    expect(await openPacket(await deriveFrameKey(secret), packet)).toEqual({
      topic: 'transcriptions',
      payload: entry,
    });
    expect(await openPacket(await deriveFrameKey('another call'), packet)).toBeNull();
    expect(
      await openPacket(await deriveFrameKey(secret), {
        ...packet,
        value: toBase64(value.subarray(1)),
      }),
    ).toBeNull();
  });
});
