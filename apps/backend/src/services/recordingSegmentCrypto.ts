import { createDecipheriv, createECDH, hkdfSync } from 'crypto';

/**
 * The objects the Xyne egress fork uploads for a recording of an end-to-end encrypted call,
 * and the encryption service's grant of the recording's storage key to the stitch worker.
 *
 * Egress (the recording's `recording` client) seals every object it uploads with the
 * recording's storage key; the stitch worker (its `stitch` client) gets the same key as a grant
 * that only its own pinned P-256 key opens, and decrypts the segments before ffmpeg.
 *
 *   object = version(1) | nonce(12) | AES-256-GCM ciphertext | tag(16)
 *   AAD    = "xyne-egress-object:v1|<recordingId>|<object file name>"
 *
 * Must match the Xyne egress (xyne-spaces-private apps/livekit-egress) recordingenc and the encryption service's
 * recording_storage_key_grant (transit_keys.rs `recording-storage/v1`).
 */

const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
const KEY_LENGTH = 32;
const OBJECT_FORMAT_VERSION = 1;
const GRANT_INFO = 'recording-storage/v1';
const OBJECT_AAD_PREFIX = 'xyne-egress-object:v1|';

export class RecordingSegmentCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecordingSegmentCryptoError';
  }
}

const gcmOpen = (key: Buffer, nonce: Buffer, sealed: Buffer, aad?: Buffer): Buffer => {
  if (sealed.length < TAG_LENGTH)
    throw new RecordingSegmentCryptoError('ciphertext shorter than its tag');
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  if (aad) decipher.setAAD(aad);
  decipher.setAuthTag(sealed.subarray(sealed.length - TAG_LENGTH));
  try {
    return Buffer.concat([
      decipher.update(sealed.subarray(0, sealed.length - TAG_LENGTH)),
      decipher.final(),
    ]);
  } catch {
    throw new RecordingSegmentCryptoError('authentication failed');
  }
};

/** "<version>:<hex P-256 private scalar>" -> version and key. */
export function parseClientKey(raw: string): { version: number; privateKeyHex: string } {
  const [v, hex] = raw.trim().split(':', 2);
  const version = Number(v);
  if (!Number.isInteger(version) || version < 1 || !hex || !/^[0-9a-f]+$/i.test(hex)) {
    throw new RecordingSegmentCryptoError('client key must be "<version>:<hex P-256 private key>"');
  }
  return { version, privateKeyHex: hex };
}

/** "<version>:<base64 point>,..." -> the point of `version`. */
function serverPoint(serverKeys: string, version: number): Buffer {
  for (const entry of serverKeys.split(',')) {
    const [v, point] = entry.trim().split(':', 2);
    if (Number(v) === version && point) return Buffer.from(point, 'base64');
  }
  throw new RecordingSegmentCryptoError(`no proxy server key version ${version}`);
}

/**
 * The recording's storage key from the encryption service's grant to this client: AES-256-GCM
 * (base64 of IV | ciphertext | tag) under HKDF-SHA256(ECDH(client, server), salt = client point |
 * server point, info = "recording-storage/v1" | recordingId), holding { k, recording, wk, exp }.
 */
export function openRecordingGrant(params: {
  clientKey: string;
  serverKeys: string;
  keyVersion: number;
  recordingId: string;
  grant: string;
  now?: number;
}): Buffer {
  const { privateKeyHex } = parseClientKey(params.clientKey);
  const server = serverPoint(params.serverKeys, params.keyVersion);
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(privateKeyHex, 'hex'));
  const client = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(server);
  const wrapKey = Buffer.from(
    hkdfSync(
      'sha256',
      shared,
      Buffer.concat([client, server]),
      Buffer.from(GRANT_INFO + params.recordingId, 'utf8'),
      KEY_LENGTH
    )
  );
  const raw = Buffer.from(params.grant, 'base64');
  if (raw.length < NONCE_LENGTH + TAG_LENGTH)
    throw new RecordingSegmentCryptoError('grant is not AES-GCM');
  let grant: { k?: unknown; recording?: unknown; exp?: unknown };
  try {
    grant = JSON.parse(
      gcmOpen(wrapKey, raw.subarray(0, NONCE_LENGTH), raw.subarray(NONCE_LENGTH)).toString('utf8')
    );
  } catch (error) {
    if (error instanceof RecordingSegmentCryptoError)
      throw new RecordingSegmentCryptoError("grant does not open with this client's key");
    throw error;
  }
  if (grant.recording !== params.recordingId)
    throw new RecordingSegmentCryptoError('grant is for another recording');
  if (typeof grant.exp !== 'number' || (params.now ?? Date.now()) > grant.exp)
    throw new RecordingSegmentCryptoError('grant has expired');
  const key = typeof grant.k === 'string' ? Buffer.from(grant.k, 'base64') : Buffer.alloc(0);
  if (key.length !== KEY_LENGTH)
    throw new RecordingSegmentCryptoError('grant holds no 32-byte key');
  return key;
}

const objectAad = (recordingId: string, name: string): Buffer =>
  Buffer.from(`${OBJECT_AAD_PREFIX}${recordingId}|${name}`, 'utf8');

/** Decrypt one object egress uploaded; `name` is its file name. Throws on any tampering. */
export function openEgressObject(
  key: Buffer,
  recordingId: string,
  name: string,
  blob: Buffer
): Buffer {
  if (blob.length < 1 + NONCE_LENGTH + TAG_LENGTH || blob[0] !== OBJECT_FORMAT_VERSION) {
    throw new RecordingSegmentCryptoError(`${name} is not an encrypted recording object`);
  }
  return gcmOpen(
    key,
    blob.subarray(1, 1 + NONCE_LENGTH),
    blob.subarray(1 + NONCE_LENGTH),
    objectAad(recordingId, name)
  );
}
