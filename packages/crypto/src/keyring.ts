import type { TransitAesKey } from './transit-crypto.js';
import { getTransitPlatform } from './transit-platform.js';
/**
 * The client's P-256 key pair. The private key never leaves its store (WebCrypto, Secure
 * Enclave, TPM, ...); only the result of ECDH with a server public key does.
 */
export interface TransitKeyPair {
  /** Base64 uncompressed point: what the register route stores for the session. */
  publicKey: string;
  /** ECDH with a server's raw uncompressed public point → the 32-byte shared secret. */
  deriveSharedSecret(serverPoint: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer>;
}

export interface TransitServerKey {
  version: number;
  /** Base64 uncompressed P-256 point. */
  publicKey: string;
}

/** The encryption service's public keys; new ciphertext goes under `current`. */
export interface TransitServerKeys {
  current: number;
  keys: TransitServerKey[];
}

/**
 * Where the client's key pairs live between page loads: one per scope (a workspace id), each
 * registered with the session for that workspace. A device has exactly one store, chosen from
 * what it has: its secure hardware when it has some, else that platform's software store.
 * A store that fails throws TransitKeyUnavailableError; nothing falls back to another store.
 */
export interface TransitKeyStore {
  /** The key pair kept for `scope`, created on first use. */
  getOrCreate(scope: string): Promise<TransitKeyPair>;
  /** Deletes every key pair this store keeps. */
  clear(): Promise<void>;
}

const TRANSIT_KEY_SCOPE = /^[A-Za-z0-9_-]{1,48}$/;

/** Whether `scope` can name a key pair in a store; stores refuse anything else. */
export function isTransitKeyScope(scope: unknown): scope is string {
  return typeof scope === 'string' && TRANSIT_KEY_SCOPE.test(scope);
}

/** The device's transit key store gave no key. Shown to the user, never answered with another key. */
export class TransitKeyUnavailableError extends Error {
  constructor(
    /** The store this device uses: `secure_enclave`, `tpm`, `wrapped`, `indexeddb`, ... */
    readonly storage: string,
    reason: string,
  ) {
    super(`Transit key unavailable (${storage}): ${reason}`);
    this.name = 'TransitKeyUnavailableError';
  }
}

const TRANSIT_KEY_ID_PREFIX = 'tk-';
/** What the service encrypts to this client (decrypt only). */
const DERIVE_INFO = 'transit/v1';
/** What this client encrypts to the service (encrypt only; F-002). */
const INBOUND_INFO = 'transit-in/v1';
const CANVAS_OPEN_INFO = 'canvas-open/v1';
const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;

export function transitKeyId(version: number): string {
  return `${TRANSIT_KEY_ID_PREFIX}${version}`;
}

/** The server key version a transit key id names; `null` for anything else. */
export function parseTransitKeyId(keyId: string): number | null {
  if (!keyId.startsWith(TRANSIT_KEY_ID_PREFIX)) return null;
  const rest = keyId.slice(TRANSIT_KEY_ID_PREFIX.length);
  return /^\d+$/.test(rest) ? Number(rest) : null;
}

export function toBase64(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (let i = 0; i < view.length; i++) binary += String.fromCharCode(view[i]);
  return btoa(binary);
}

export function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** A pair whose private key is a WebCrypto handle (`deriveBits` only), never raw bytes. */
export function webCryptoTransitKeyPair(privateKey: CryptoKey, publicKey: string): TransitKeyPair {
  return {
    publicKey,
    async deriveSharedSecret(serverPoint) {
      const serverKey = await crypto.subtle.importKey('raw', serverPoint, ECDH, false, []);
      return crypto.subtle.deriveBits({ name: 'ECDH', public: serverKey }, privateKey, 256);
    },
  };
}

/** A fresh non-extractable ECDH pair, kept by no store. */
export async function generateTransitKeyPair(): Promise<TransitKeyPair> {
  const pair = await crypto.subtle.generateKey(ECDH, false, ['deriveBits']);
  const publicKey = toBase64(await crypto.subtle.exportKey('raw', pair.publicKey));
  return webCryptoTransitKeyPair(pair.privateKey, publicKey);
}

/**
 * Static ECDH with one server key version, then HKDF-SHA256 with salt = clientPoint ||
 * serverPoint and info "transit/v1": the same AES-256-GCM key the encryption service
 * derives from its private key and the client's public key.
 */
export async function deriveTransitKey(
  pair: TransitKeyPair,
  serverPublicKey: string,
): Promise<TransitAesKey> {
  return deriveFromShared(pair, serverPublicKey, new TextEncoder().encode(DERIVE_INFO));
}

/**
 * A key for one purpose other than data transit, named by `info` (`transit-pop/v1`,
 * `transit-otp/v1`): the same ECDH secret and salt as the transit key, never the data key.
 */
export async function deriveLabeledKey(
  pair: TransitKeyPair,
  serverPublicKey: string,
  info: string,
): Promise<TransitAesKey> {
  return deriveFromShared(pair, serverPublicKey, new TextEncoder().encode(info));
}

async function deriveFromShared(
  pair: TransitKeyPair,
  serverPublicKey: string,
  info: Uint8Array<ArrayBuffer>,
): Promise<TransitAesKey> {
  const clientPoint = fromBase64(pair.publicKey);
  const serverPoint = fromBase64(serverPublicKey);
  const shared = await pair.deriveSharedSecret(serverPoint);
  const salt = new Uint8Array(clientPoint.length + serverPoint.length);
  salt.set(clientPoint, 0);
  salt.set(serverPoint, clientPoint.length);
  return getTransitPlatform().crypto.deriveKey(shared, salt, info);
}

/**
 * Transit keys by server key version, derived from the client's key pair and the server's
 * public keys. New ciphertext goes under the current version; any listed version decrypts.
 * One key per direction (F-002): `current()` is what this client encrypts to the service
 * (info `transit-in/v1`, the only transit key the service opens), `forKeyId()` what the service
 * encrypted to this client (info `transit/v1`).
 * A key id naming a version not seen yet (a rotated server key) triggers one refetch of the
 * server keys. Keys never leave memory.
 */
export class TransitKeyring {
  private readonly derived = new Map<number, Promise<TransitAesKey>>();
  private readonly inbound = new Map<number, Promise<TransitAesKey>>();
  private serverKeys: TransitServerKeys;
  private refetching: Promise<TransitServerKeys> | null = null;

  constructor(
    private readonly pair: TransitKeyPair,
    serverKeys: TransitServerKeys,
    private readonly fetchServerKeys: () => Promise<TransitServerKeys>,
  ) {
    this.serverKeys = serverKeys;
  }

  /** Base64 P-256 point the client registers for its session (`POST /api/transit/register`). */
  get clientPublicKey(): string {
    return this.pair.publicKey;
  }

  /** The key new ciphertext for the service goes under (`transit-in/v1`). */
  async current(): Promise<{ key: TransitAesKey; keyId: string }> {
    const version = this.serverKeys.current;
    return { key: await this.forVersion(version, this.inbound, INBOUND_INFO), keyId: transitKeyId(version) };
  }

  /** The key the service encrypted `keyId` ciphertext to this client under (`transit/v1`). */
  async forKeyId(keyId: string): Promise<TransitAesKey> {
    const version = parseTransitKeyId(keyId);
    if (version === null) throw new Error(`Not a transit key id: ${keyId}`);
    if (!this.has(version)) {
      await this.refetch();
      if (!this.has(version))
        throw new Error(`Server transit key version ${version} is not available`);
    }
    return this.forVersion(version);
  }

  clear(): void {
    this.derived.clear();
  }

  /** the key an open-key answer (`CK:v1|tk-N|…`) is sealed under, info "canvas-open/v1" ‖ canvasId. */
  async canvasOpenKey(keyId: string, canvasId: string): Promise<TransitAesKey> {
    await this.forKeyId(keyId);
    const version = parseTransitKeyId(keyId)!;
    const server = this.serverKeys.keys.find(k => k.version === version)!;
    const label = new TextEncoder().encode(CANVAS_OPEN_INFO);
    const id = new TextEncoder().encode(canvasId);
    const info = new Uint8Array(label.length + id.length);
    info.set(label, 0);
    info.set(id, label.length);
    return deriveFromShared(this.pair, server.publicKey, info);
  }

  private has(version: number): boolean {
    return this.serverKeys.keys.some(k => k.version === version);
  }

  private forVersion(
    version: number,
    cache: Map<number, Promise<TransitAesKey>> = this.derived,
    info: string = DERIVE_INFO,
  ): Promise<TransitAesKey> {
    let pending = cache.get(version);
    if (!pending) {
      const server = this.serverKeys.keys.find(k => k.version === version);
      if (!server)
        return Promise.reject(new Error(`Server transit key version ${version} is not available`));
      pending = deriveLabeledKey(this.pair, server.publicKey, info);
      pending.catch(() => cache.delete(version));
      cache.set(version, pending);
    }
    return pending;
  }

  private refetch(): Promise<TransitServerKeys> {
    if (!this.refetching) {
      this.refetching = this.fetchServerKeys()
        .then(keys => {
          this.serverKeys = keys;
          return keys;
        })
        .finally(() => {
          this.refetching = null;
        });
    }
    return this.refetching;
  }
}
