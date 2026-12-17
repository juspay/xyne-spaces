import type { TransitAesKey } from './transit-crypto.js';
import { unavailable } from './unavailable.js';

/** The client's key pair. */
export interface TransitKeyPair {
  publicKey: string;
  deriveSharedSecret(serverPoint: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer>;
}

export interface TransitServerKey {
  version: number;
  publicKey: string;
}

export interface TransitServerKeys {
  current: number;
  keys: TransitServerKey[];
}

/** Where the client's key pairs live between page loads, one per scope (a workspace id). */
export interface TransitKeyStore {
  getOrCreate(scope: string): Promise<TransitKeyPair>;
  clear(): Promise<void>;
}

const TRANSIT_KEY_SCOPE = /^[A-Za-z0-9_-]{1,48}$/;

/** Whether `scope` can name a key pair in a store; stores refuse anything else. */
export function isTransitKeyScope(scope: unknown): scope is string {
  return typeof scope === 'string' && TRANSIT_KEY_SCOPE.test(scope);
}

/** The device's transit key store gave no key. */
export class TransitKeyUnavailableError extends Error {
  constructor(
    readonly storage: string,
    reason: string,
  ) {
    super(`Transit key unavailable (${storage}): ${reason}`);
    this.name = 'TransitKeyUnavailableError';
  }
}

const TRANSIT_KEY_ID_PREFIX = 'tk-';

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

export function webCryptoTransitKeyPair(_privateKey: CryptoKey, _publicKey: string): TransitKeyPair {
  return unavailable('webCryptoTransitKeyPair');
}

export async function generateTransitKeyPair(): Promise<TransitKeyPair> {
  return unavailable('generateTransitKeyPair');
}

export async function deriveTransitKey(_pair: TransitKeyPair, _serverPublicKey: string): Promise<TransitAesKey> {
  return unavailable('deriveTransitKey');
}

export async function deriveLabeledKey(
  _pair: TransitKeyPair,
  _serverPublicKey: string,
  _info: string,
): Promise<TransitAesKey> {
  return unavailable('deriveLabeledKey');
}

/** A session's transit keys. Nothing in this build can derive one. */
export class TransitKeyring {
  constructor(
    private readonly pair: TransitKeyPair,
    _serverKeys: TransitServerKeys,
    _fetchServerKeys: () => Promise<TransitServerKeys>,
  ) {}

  get clientPublicKey(): string {
    return this.pair.publicKey;
  }

  async current(): Promise<{ key: TransitAesKey; keyId: string }> {
    return unavailable('TransitKeyring.current');
  }

  async forKeyId(_keyId: string): Promise<TransitAesKey> {
    return unavailable('TransitKeyring.forKeyId');
  }

  clear(): void {}

  async canvasOpenKey(_keyId: string, _canvasId: string): Promise<TransitAesKey> {
    return unavailable('TransitKeyring.canvasOpenKey');
  }
}
