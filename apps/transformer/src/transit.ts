// Transit sealing for the encryption service's calls, the same scheme as enc-rust's
// `src/transit_keys.rs`: static ECDH between this service's versioned P-256 key pairs
// (TRANSFORMER_TRANSIT_KEYS, a KMS secret) and the encryption service's pinned P-256 public keys
// (TRANSFORMER_TRANSIT_PEER_KEYS). Both sides derive the same AES-256-GCM key with
// HKDF-SHA256(shared secret, salt = transformerPoint || encPoint, info = "transformer/v1"), so no
// key is transmitted and nothing is stored: plaintext is sealed to *this* key pair, and a caller
// that was re-pointed at another host hands it a ciphertext that host cannot open.
//
// The salt's order is the one enc-rust uses (`salt = clientPoint || serverPoint`, where the
// transformer is its pinned "client" and enc itself the "server"): this service's own point first,
// the encryption service's second. Both halves must agree byte for byte — see transit.test.ts,
// which pins the same vector as the Rust test of the same name.
import { createCipheriv, createDecipheriv, createECDH, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

/** `info` of the derived key: a sibling of enc-rust's data transit key, never the same key. */
const DERIVE_INFO = 'transformer/v1';
const CURVE = 'prime256v1';
const POINT_LENGTH = 65;
const PRIVATE_KEY_LENGTH = 32;
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
/** `x-transit-key: <enc key version>.<transformer key version>` on a sealed request. */
export const TRANSIT_KEY_HEADER = 'x-transit-key';

/** One of this service's key pairs: the scalar as TRANSFORMER_TRANSIT_KEYS gives it, and its point. */
export type TransitKeyPair = { version: number; privateKey: Buffer; point: Buffer };
/** One pinned encryption-service public key. */
export type TransitPeerKey = { version: number; point: Buffer };

export type TransitConfig = {
  /** This service's key pairs; empty = sealing not configured. */
  own: TransitKeyPair[];
  /** The encryption service's pinned public keys; empty = sealing not configured. */
  peers: TransitPeerKey[];
  /** TRANSFORMER_REQUIRE_TRANSIT: refuse a request that is not sealed. */
  required: boolean;
};

/** The versions a sealed request names, from its `x-transit-key`. */
export type TransitKeyRef = { encVersion: number; transformerVersion: number };

/** A sealed request or response could not be opened: never the reason, only that it failed. */
export class TransitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TransitError';
  }
}

function parseVersion(raw: string, variable: string): number {
  const version = Number(raw);
  if (!Number.isInteger(version) || version < 0) throw new Error(`${variable}: "${raw}" is not a key version`);
  return version;
}

/**
 * TRANSFORMER_TRANSIT_KEYS: `<version>:<64 hex>` comma separated, this service's P-256 key pairs.
 * The highest version is the current one; every listed version still opens what was sealed to it.
 */
export function parseOwnKeys(raw: string, variable = 'TRANSFORMER_TRANSIT_KEYS'): TransitKeyPair[] {
  const keys = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry): TransitKeyPair => {
      const at = entry.indexOf(':');
      if (at < 0) throw new Error(`${variable} must be "<version>:<64 hex>" entries`);
      const version = parseVersion(entry.slice(0, at), variable);
      const hex = entry.slice(at + 1).trim();
      if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error(`${variable} version ${version} is not a 32-byte hex private key`);
      const privateKey = Buffer.from(hex, 'hex');
      let point: Buffer;
      try {
        const ecdh = createECDH(CURVE);
        ecdh.setPrivateKey(privateKey);
        point = ecdh.getPublicKey();
      } catch {
        throw new Error(`${variable} version ${version} is not a valid P-256 private key`);
      }
      return { version, privateKey, point };
    });
  const versions = new Set(keys.map((k) => k.version));
  if (versions.size !== keys.length) throw new Error(`${variable} lists a version twice`);
  return keys.sort((a, b) => a.version - b.version);
}

/**
 * TRANSFORMER_TRANSIT_PEER_KEYS: `<version>:<base64 uncompressed P-256 point>` comma separated,
 * the encryption service's public keys (`PROXY_TRANSIT_SERVER_KEYS`, which it publishes). Public
 * data, so it is plain env and not a KMS secret.
 */
export function parsePeerKeys(raw: string, variable = 'TRANSFORMER_TRANSIT_PEER_KEYS'): TransitPeerKey[] {
  const keys = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry): TransitPeerKey => {
      const at = entry.indexOf(':');
      if (at < 0) throw new Error(`${variable} must be "<version>:<base64 point>" entries`);
      const version = parseVersion(entry.slice(0, at), variable);
      const point = Buffer.from(entry.slice(at + 1).trim(), 'base64');
      if (point.length !== POINT_LENGTH || point[0] !== 0x04) {
        throw new Error(`${variable} version ${version} must be a base64 uncompressed P-256 point`);
      }
      return { version, point };
    });
  const versions = new Set(keys.map((k) => k.version));
  if (versions.size !== keys.length) throw new Error(`${variable} lists a version twice`);
  return keys.sort((a, b) => a.version - b.version);
}

/** Sealing is on only with both halves: a key pair of ours and a pinned key of theirs. */
export function transitConfigured(config: TransitConfig): boolean {
  return config.own.length > 0 && config.peers.length > 0;
}

/**
 * The AES-256-GCM key shared with the encryption service: ECDH between our `version` key pair and
 * their pinned `encVersion` point, then HKDF-SHA256 with `salt = ourPoint || theirPoint`.
 *
 * The salt is not symmetric, so `ownKey` must be *this service's* pair and `peerPoint` the
 * encryption service's: called the other way round it derives a different key and nothing opens.
 */
export function deriveKey(ownKey: TransitKeyPair, peerPoint: Buffer): Buffer {
  const ecdh = createECDH(CURVE);
  ecdh.setPrivateKey(ownKey.privateKey);
  let shared: Buffer;
  try {
    shared = ecdh.computeSecret(peerPoint);
  } catch {
    throw new TransitError('peer key is not a valid P-256 point');
  }
  const salt = Buffer.concat([ownKey.point, peerPoint]);
  return Buffer.from(hkdfSync('sha256', shared, salt, Buffer.from(DERIVE_INFO, 'utf8'), 32));
}

/** Derived keys per (enc version, transformer version): the ECDH runs once, not once a request. */
export class TransitKeys {
  private readonly derived = new Map<string, Buffer>();
  private readonly config: TransitConfig;

  constructor(config: TransitConfig) {
    this.config = config;
  }

  get configured(): boolean {
    return transitConfigured(this.config);
  }

  get required(): boolean {
    return this.config.required;
  }

  /** The key a request naming `ref` is sealed under; a `TransitError` if either version is unknown. */
  key(ref: TransitKeyRef): Buffer {
    const cacheKey = `${ref.encVersion}.${ref.transformerVersion}`;
    const hit = this.derived.get(cacheKey);
    if (hit) return hit;
    const own = this.config.own.find((k) => k.version === ref.transformerVersion);
    if (!own) throw new TransitError(`transformer transit key version ${ref.transformerVersion} is not configured`);
    const peer = this.config.peers.find((k) => k.version === ref.encVersion);
    if (!peer) throw new TransitError(`encryption transit key version ${ref.encVersion} is not pinned`);
    const key = deriveKey(own, peer.point);
    this.derived.set(cacheKey, key);
    return key;
  }
}

/** `<enc version>.<transformer version>`, or null when the header is absent or malformed. */
export function parseTransitKeyHeader(raw: string | string[] | undefined): TransitKeyRef | null {
  if (typeof raw !== 'string') return null;
  const parts = raw.split('.');
  if (parts.length !== 2) return null;
  const [encVersion, transformerVersion] = parts.map(Number);
  if (![encVersion, transformerVersion].every((v) => Number.isInteger(v) && v >= 0)) return null;
  return { encVersion, transformerVersion };
}

/** `iv || ciphertext || tag`, the envelope enc-rust's `encrypt_aes_gcm_buffer` writes. */
export function seal(key: Buffer, plaintext: Buffer): Buffer {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, ciphertext, cipher.getAuthTag()]);
}

/** The plaintext of an `iv || ciphertext || tag` envelope; a `TransitError` if the tag fails. */
export function open(key: Buffer, sealed: Buffer): Buffer {
  if (sealed.length < IV_LENGTH + AUTH_TAG_LENGTH) throw new TransitError('sealed body is too short');
  const iv = sealed.subarray(0, IV_LENGTH);
  const tag = sealed.subarray(sealed.length - AUTH_TAG_LENGTH);
  const ciphertext = sealed.subarray(IV_LENGTH, sealed.length - AUTH_TAG_LENGTH);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new TransitError('sealed body does not open');
  }
}

/** What `/extract-file` sends in headers when it is not sealed: all of it is the file's own data. */
export type FileMeta = { fileName: string; mimeType: string; profile?: string };

/** The framing a sealed `/extract-file` body carries: the name and type are the file's, so they are
 * sealed with its bytes instead of travelling as `x-file-name` / `x-mime-type`.
 * `<4-byte big-endian meta length><meta JSON><file bytes>`. */
export function frameFile(meta: FileMeta, bytes: Buffer): Buffer {
  const json = Buffer.from(JSON.stringify(meta), 'utf8');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(json.length);
  return Buffer.concat([length, json, bytes]);
}

/** The meta and bytes of a framed `/extract-file` plaintext. */
export function unframeFile(frame: Buffer): { meta: FileMeta; bytes: Buffer } {
  if (frame.length < 4) throw new TransitError('framed file is too short');
  const length = frame.readUInt32BE(0);
  if (length > frame.length - 4) throw new TransitError('framed file meta length is out of range');
  let parsed: unknown;
  try {
    parsed = JSON.parse(frame.subarray(4, 4 + length).toString('utf8'));
  } catch {
    throw new TransitError('framed file meta is not JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new TransitError('framed file meta is not an object');
  const { fileName, mimeType, profile } = parsed as Record<string, unknown>;
  if (typeof fileName !== 'string' || typeof mimeType !== 'string') throw new TransitError('framed file meta needs fileName and mimeType');
  if (profile !== undefined && typeof profile !== 'string') throw new TransitError('framed file meta profile must be a string');
  return { meta: profile === undefined ? { fileName, mimeType } : { fileName, mimeType, profile }, bytes: frame.subarray(4 + length) };
}

/** Constant-time compare of two derived keys, for the tests and the key-agreement check. */
export function sameKey(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}
