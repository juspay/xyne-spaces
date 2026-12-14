import {
  type KeyObject,
  createDecipheriv,
  createECDH,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
} from "node:crypto";

/**
 * The key of the bot's call (end-to-end encrypted): the bot publishes the meeting's audio
 * encrypted with it, so LiveKit only forwards ciphertext. The backend answers each
 * /livekit request with the key in one of two forms, neither of which it can open itself
 * when the encryption service issued the key:
 *
 * - `encryptedKey`: the encryption service's key, encrypted to the bot's pinned transit key
 *   (role `meet-bot`): `ENC:v1|tk-<server version>|base64(iv || ciphertext || tag)` of
 *   `{"callId","key"}`. ECDH(P-256) with the server key, HKDF-SHA256 (salt = bot point ||
 *   server point, info "transit/v1"), AES-256-GCM. As the transcription agent's agent_transit.py.
 * - `sealedKey`: a key the backend derives (local runs), sealed to the one-time X25519 key
 *   the bot sent with that request: HKDF-SHA256 (no salt, info "xyne-agent-call-key:v1"),
 *   AES-256-GCM with the room name as AAD. As the agent's call_session.py.
 *
 * The key never leaves memory: never log it, nor anything it opens.
 */

const TRANSIT_INFO = Buffer.from("transit/v1", "utf8");
const SEAL_INFO = Buffer.from("xyne-agent-call-key:v1", "utf8");
const TRANSIT_FIELD = /^ENC:v1\|tk-(\d+)\|([A-Za-z0-9+/]+={0,2})$/;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const POINT_LENGTH = 65;

export class CallKeyError extends Error {
  override readonly name = "CallKeyError";
}

/** The bot's pinned transit key (MEET_BOT_TRANSIT_CLIENT_KEY) and the encryption service's public keys. */
export interface TransitKey {
  version: number;
  open(value: string): string;
}

/** `<version>:<64 hex P-256 scalar>`, as the agents' transit keys. */
export function parseClientKey(raw: string): { version: number; scalar: Buffer } {
  const match = /^(\d+):([0-9a-fA-F]{64})$/.exec(raw.trim());
  const version = match ? Number(match[1]) : 0;
  if (!match || version < 1) throw new CallKeyError("MEET_BOT_TRANSIT_CLIENT_KEY must be <version>:<64 hex P-256 scalar>");
  return { version, scalar: Buffer.from(match[2]!, "hex") };
}

/** `<version>:<base64 uncompressed P-256 point>,…`: the encryption service's transit public keys. */
export function parseServerKeys(raw: string): Map<number, Buffer> {
  const points = new Map<number, Buffer>();
  for (const entry of raw.split(",").map((e) => e.trim()).filter(Boolean)) {
    const match = /^(\d+):([A-Za-z0-9+/]+={0,2})$/.exec(entry);
    const point = match ? Buffer.from(match[2]!, "base64") : null;
    if (!match || !point || point.length !== POINT_LENGTH || point[0] !== 0x04) {
      throw new CallKeyError("MEET_BOT_TRANSIT_SERVER_KEYS must be <version>:<base64 65-byte P-256 point>,…");
    }
    points.set(Number(match[1]), point);
  }
  if (points.size === 0) throw new CallKeyError("MEET_BOT_TRANSIT_SERVER_KEYS is empty");
  return points;
}

export function transitKey(clientKey: string, serverKeys: string): TransitKey {
  const { version, scalar } = parseClientKey(clientKey);
  const servers = parseServerKeys(serverKeys);
  const ecdh = createECDH("prime256v1");
  try {
    ecdh.setPrivateKey(scalar);
  } catch {
    throw new CallKeyError("MEET_BOT_TRANSIT_CLIENT_KEY is not a valid P-256 scalar");
  }
  const ownPoint = ecdh.getPublicKey();
  return {
    version,
    open(value: string): string {
      const match = TRANSIT_FIELD.exec(value);
      if (!match) throw new CallKeyError("not transit ciphertext");
      const serverPoint = servers.get(Number(match[1]));
      if (!serverPoint) throw new CallKeyError(`server key tk-${match[1]} is not pinned`);
      const raw = Buffer.from(match[2]!, "base64");
      if (raw.length < IV_LENGTH + TAG_LENGTH) throw new CallKeyError("ciphertext too short");
      const shared = ecdh.computeSecret(serverPoint);
      const key = Buffer.from(hkdfSync("sha256", shared, Buffer.concat([ownPoint, serverPoint]), TRANSIT_INFO, 32));
      return aesGcmOpen(key, raw.subarray(0, IV_LENGTH), raw.subarray(IV_LENGTH), null, "the bot's transit key");
    },
  };
}

/** A one-time X25519 key for one /livekit request; `publicKey` is base64 of the raw 32 bytes. */
export function oneTimeKey(): { publicKey: string; privateKey: KeyObject } {
  const pair = generateKeyPairSync("x25519");
  const x = pair.publicKey.export({ format: "jwk" }).x as string;
  return { publicKey: Buffer.from(x, "base64url").toString("base64"), privateKey: pair.privateKey };
}

export interface SealedCallKey {
  ephemeralPublicKey: string;
  nonce: string;
  ciphertext: string;
}

/** What the backend answered about the key; exactly one form is expected. */
export interface CallKeyAnswer {
  encrypted?: boolean;
  encryptedKey?: string;
  sealedKey?: SealedCallKey;
}

/**
 * The call key for room `roomName` from the backend's answer. Throws, rather than return
 * nothing, for any answer without a usable key: the bot never publishes in clear.
 */
export function openCallKey(answer: CallKeyAnswer, roomName: string, oneTime: KeyObject, transit: TransitKey | null): string {
  if (answer.encrypted !== true) throw new CallKeyError("the call is not end-to-end encrypted");
  if (answer.encryptedKey) {
    if (!transit) throw new CallKeyError("the call key is for the bot's transit key, which is not configured");
    let payload: { callId?: unknown; key?: unknown };
    try {
      payload = JSON.parse(transit.open(answer.encryptedKey)) as typeof payload;
    } catch (error) {
      if (error instanceof CallKeyError) throw error;
      throw new CallKeyError("call key payload is not JSON");
    }
    // A key relayed for another call must not be swapped in.
    if (payload.callId !== roomName) throw new CallKeyError("call key is for another call");
    if (typeof payload.key !== "string" || !payload.key) throw new CallKeyError("call key payload has no key");
    return payload.key;
  }
  if (answer.sealedKey) {
    const { ephemeralPublicKey, nonce, ciphertext } = answer.sealedKey;
    const ephemeral = Buffer.from(ephemeralPublicKey, "base64");
    if (ephemeral.length !== 32) throw new CallKeyError("sealed key has a bad ephemeral key");
    const shared = diffieHellman({
      privateKey: oneTime,
      publicKey: createPublicKey({ key: { kty: "OKP", crv: "X25519", x: ephemeral.toString("base64url") }, format: "jwk" }),
    });
    if (shared.every((byte) => byte === 0)) throw new CallKeyError("sealed key has a small-order ephemeral key");
    const key = Buffer.from(hkdfSync("sha256", shared, Buffer.alloc(0), SEAL_INFO, 32));
    const opened = aesGcmOpen(key, Buffer.from(nonce, "base64"), Buffer.from(ciphertext, "base64"), roomName, "the one-time key");
    if (!opened) throw new CallKeyError("sealed key is empty");
    return opened;
  }
  throw new CallKeyError("no call key in the answer");
}

function aesGcmOpen(key: Buffer, iv: Buffer, sealed: Buffer, aad: string | null, what: string): string {
  if (iv.length !== IV_LENGTH || sealed.length < TAG_LENGTH) throw new CallKeyError("malformed ciphertext");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    if (aad !== null) decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(sealed.subarray(sealed.length - TAG_LENGTH));
    return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - TAG_LENGTH)), decipher.final()]).toString("utf8");
  } catch {
    // Never echo key material.
    throw new CallKeyError(`call key does not open with ${what}`);
  }
}
