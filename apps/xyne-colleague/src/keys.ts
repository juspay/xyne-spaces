// The call's E2EE key, which the backend never hands the colleague in clear (apps/backend/src/
// services/xyneColleague.ts). Same schemes as the transcription agent (python-agent/infra/call_session.py
// and agent_transit.py):
//   - sealedKey: a derived call key sealed to the colleague's one-time X25519 key: X25519 -> HKDF-SHA256
//     (info "xyne-agent-call-key:v1") -> AES-256-GCM with the room name as AAD;
//   - encryptedKey: a service-issued call key that the encryption service encrypted to the colleague's own
//     pinned P-256 key (role "voice-agent", never the transcription agent's): ECDH -> HKDF-SHA256
//     (salt = clientPoint || serverPoint, info "transit/v1") -> AES-256-GCM, as
//     `ENC:v1|tk-<server version>|base64(iv || ciphertext || tag)` over `{"callId","key"}`.
// Either one opens only for the room in the colleague's LiveKit token.
import { createDecipheriv, createECDH, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CFG } from './config.ts';

export interface CallKeys { encrypted?: boolean; sealedKey?: { ephemeralPublicKey: string; nonce: string; ciphertext: string }; encryptedKey?: string }

const b64 = (s: string): Buffer => Buffer.from(s, 'base64');

function aesGcmOpen(key: Buffer, iv: Buffer, sealed: Buffer, aad?: Buffer): string {
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  if (aad) decipher.setAAD(aad);
  decipher.setAuthTag(sealed.subarray(-16));
  return Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]).toString('utf8');
}

// One-time X25519 key: replaced after each call key it opens.
let oneTime: { publicKey: string; privateKey: KeyObject };
function newOneTimeKey(): void {
  const pair = generateKeyPairSync('x25519');
  oneTime = { publicKey: Buffer.from(pair.publicKey.export({ format: 'jwk' }).x!, 'base64url').toString('base64'), privateKey: pair.privateKey };
}
newOneTimeKey();

// The colleague's pinned transit key: `<version>:<64 hex P-256 scalar>`, from a mounted secret file
// (COLLEAGUE_TRANSIT_CLIENT_KEY_FILE) or COLLEAGUE_TRANSIT_CLIENT_KEY locally. Never logged.
function loadTransit(): { version: number; ecdh: ReturnType<typeof createECDH>; servers: Map<number, Buffer> } | null {
  const file = CFG.transitClientKeyFile;
  const raw = (file ? (() => { try { return readFileSync(file, 'utf8'); } catch { return ''; } })() : '') || CFG.transitClientKey;
  if (!raw.trim()) return null;
  const match = /^(\d+):([0-9a-fA-F]{64})$/.exec(raw.trim());
  if (!match || Number(match[1]) < 1) throw new Error('COLLEAGUE_TRANSIT_CLIENT_KEY must be <version>:<64 hex P-256 scalar>');
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(match[2]!, 'hex'));
  const servers = new Map<number, Buffer>();
  for (const entry of CFG.transitServerKeys.split(',').map((e) => e.trim()).filter(Boolean)) {
    const [version, point] = entry.split(':');
    if (!/^\d+$/.test(version ?? '') || b64(point ?? '').length !== 65) throw new Error('COLLEAGUE_TRANSIT_SERVER_KEYS must be <version>:<base64 P-256 point>,...');
    servers.set(Number(version), b64(point!));
  }
  if (!servers.size) throw new Error('COLLEAGUE_TRANSIT_SERVER_KEYS is required with a transit client key');
  return { version: Number(match[1]), ecdh, servers };
}
const transit = loadTransit();

/** What the backend needs to send the colleague a call key (GET /status). */
export const keyInfo = (): { publicKey: string; transitKeyVersion?: number } =>
  ({ publicKey: oneTime.publicKey, ...(transit ? { transitKeyVersion: transit.version } : {}) });

/** The room a LiveKit token admits to (LiveKit itself checks the token; this only reads it). */
export function roomOf(token: string): string {
  const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { video?: { room?: string } };
  if (!payload.video?.room) throw new Error('the token names no room');
  return payload.video.room;
}

/** The call key for `room`, or null for an unencrypted call. Throws when it doesn't open. */
export function openCallKey(room: string, keys: CallKeys): string | null {
  if (keys.sealedKey) {
    const { ephemeralPublicKey, nonce, ciphertext } = keys.sealedKey;
    const peer = createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: b64(ephemeralPublicKey).toString('base64url') }, format: 'jwk' });
    const shared = diffieHellman({ privateKey: oneTime.privateKey, publicKey: peer });
    const wrapKey = Buffer.from(hkdfSync('sha256', shared, Buffer.alloc(0), 'xyne-agent-call-key:v1', 32));
    try {
      return aesGcmOpen(wrapKey, b64(nonce), b64(ciphertext), Buffer.from(room, 'utf8'));
    } catch {
      throw new Error('the sealed call key does not open (another call, or an old one-time key)');
    } finally {
      newOneTimeKey();
    }
  }
  if (keys.encryptedKey) {
    if (!transit) throw new Error('the call key is service-issued but the colleague has no transit key');
    const match = /^ENC:v1\|tk-(\d+)\|([A-Za-z0-9+/]+={0,2})$/.exec(keys.encryptedKey);
    if (!match) throw new Error('the call key is not transit ciphertext');
    const server = transit.servers.get(Number(match[1]));
    if (!server) throw new Error(`server key tk-${match[1]} is not pinned`);
    const raw = b64(match[2]!);
    if (raw.length < 12 + 16) throw new Error('the call key ciphertext is too short');
    const shared = transit.ecdh.computeSecret(server);
    const salt = Buffer.concat([transit.ecdh.getPublicKey(), server]);
    const key = Buffer.from(hkdfSync('sha256', shared, salt, 'transit/v1', 32));
    let payload: { callId?: unknown; key?: unknown };
    try {
      payload = JSON.parse(aesGcmOpen(key, raw.subarray(0, 12), raw.subarray(12))) as typeof payload;
    } catch {
      throw new Error('the call key does not open with the colleague\'s transit key');
    }
    if (payload.callId !== room) throw new Error('the call key is for another call');
    if (typeof payload.key !== 'string' || !payload.key) throw new Error('the call key payload has no key');
    return payload.key;
  }
  if (keys.encrypted) throw new Error('the call is encrypted but no key came with it');
  return null;
}
