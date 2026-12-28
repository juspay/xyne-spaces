/**
 * LiveKit's end-to-end encryption, for a recording sent over the backend's socket instead of a
 * room: the media service and the encryption service read these exactly as they read a call's.
 */

const SALT = new TextEncoder().encode('LKFrameEncryptionKey');
const IV_LENGTH = 12;

/** The frame key every call client derives from the call key (LiveKit's string-key path). */
export async function deriveFrameKey(secret: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: SALT, hash: 'SHA-256', iterations: 100_000 },
    material,
    { name: 'AES-GCM', length: 128 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** One Opus frame as LiveKit sends it: `TOC ‖ AES-GCM(rest) ‖ iv ‖ ivLength ‖ keyIndex`, TOC as AAD. */
export async function encryptFrame(key: CryptoKey, opus: Uint8Array): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const toc = opus.slice(0, 1);
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: toc }, key, opus.slice(1)),
  );
  const out = new Uint8Array(1 + sealed.length + IV_LENGTH + 2);
  out.set(toc);
  out.set(sealed, 1);
  out.set(iv, 1 + sealed.length);
  out.set([IV_LENGTH, 0], 1 + sealed.length + IV_LENGTH);
  return out;
}

/** A data packet the encryption service made for the room: `{ topic, payload }`, or null if it does not open. */
export async function openPacket(
  key: CryptoKey,
  packet: { iv: string; value: string },
): Promise<{ topic: string; payload: Uint8Array } | null> {
  try {
    const plain = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: fromBase64(packet.iv) },
        key,
        fromBase64(packet.value),
      ),
    );
    // EncryptedPacketPayload { user (1): UserPacket { payload (2), topic (4) } }
    const user = protobufFields(plain).get(1);
    if (!user) return null;
    const fields = protobufFields(user);
    return {
      topic: new TextDecoder().decode(fields.get(4) ?? new Uint8Array()),
      payload: fields.get(2) ?? new Uint8Array(),
    };
  } catch {
    return null;
  }
}

/** The length-delimited fields of a protobuf message, by number; other wire types are skipped. */
function protobufFields(bytes: Uint8Array): Map<number, Uint8Array> {
  const fields = new Map<number, Uint8Array>();
  let at = 0;
  const varint = (): number => {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      if (at >= bytes.length || shift > 28) throw new Error('bad varint');
      const b = bytes[at++] ?? 0;
      value |= (b & 0x7f) << shift;
      if (b < 0x80) return value >>> 0;
    }
  };
  while (at < bytes.length) {
    const tag = varint();
    const wire = tag & 7;
    if (wire === 0) varint();
    else if (wire === 1) at += 8;
    else if (wire === 5) at += 4;
    else if (wire === 2) {
      const len = varint();
      if (at + len > bytes.length) throw new Error('truncated field');
      fields.set(tag >>> 3, bytes.subarray(at, at + len));
      at += len;
    } else throw new Error('unsupported wire type');
  }
  return fields;
}

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromBase64(s: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(s), c => c.charCodeAt(0));
}
