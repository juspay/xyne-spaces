import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';

/**
 * Compact JWS signed with Ed25519 (`{ alg: 'EdDSA', typ }`), for the backend's own tokens: scope tokens,
 * users' access tokens and Claw user tokens, all with the one key of auth/core/tokens/tokenSignKey.ts.
 */
export interface Ed25519Key {
  privateKey: KeyObject;
  publicKey: KeyObject;
}

// PKCS#8 wrapping of a raw 32-byte Ed25519 seed (RFC 8410).
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

/** The key pair of a 64 hex character Ed25519 seed. */
export function ed25519KeyFromSeed(seedHex: string): Ed25519Key {
  const privateKey = createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(seedHex, 'hex')]), format: 'der', type: 'pkcs8' });
  return { privateKey, publicKey: createPublicKey(privateKey) };
}

// SPKI wrapping of a raw 32-byte Ed25519 public key (RFC 8410).
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/** The public key of a 64 hex character raw Ed25519 public key (the format ed25519PublicKeyHex gives). */
export function ed25519PublicKeyFromHex(publicHex: string): Pick<Ed25519Key, 'publicKey'> {
  return { publicKey: createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(publicHex, 'hex')]), format: 'der', type: 'spki' }) };
}

/** `key`'s raw 32-byte public key, as 64 hex characters. */
export function ed25519PublicKeyHex(key: Pick<Ed25519Key, 'publicKey'>): string {
  return key.publicKey.export({ format: 'der', type: 'spki' }).subarray(ED25519_SPKI_PREFIX.length).toString('hex');
}

const base64url = (value: Buffer | string): string => Buffer.from(value).toString('base64url');

/** `payload` as a compact JWS of type `typ`. */
export function signEdJws(typ: string, payload: object, key: Pick<Ed25519Key, 'privateKey'>): string {
  const header = base64url(JSON.stringify({ alg: 'EdDSA', typ }));
  const body = base64url(JSON.stringify(payload));
  const signature = sign(null, Buffer.from(`${header}.${body}`), key.privateKey);
  return `${header}.${body}.${base64url(signature)}`;
}

export type DecodedJws = { header: Record<string, unknown>; payload: Record<string, unknown> };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A compact JWS's header and payload, read WITHOUT checking its signature; null when it is not one. */
export function decodeJwsUnverified(token: string): DecodedJws | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const header: unknown = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    const payload: unknown = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return isObject(header) && isObject(payload) ? { header, payload } : null;
  } catch {
    return null;
  }
}

/**
 * The payload of `token` when it is an EdDSA JWS of type `typ` signed by `key`; null otherwise. Claims
 * (exp, aud, ...) are the caller's to check.
 */
export function verifyEdJws(token: string, typ: string, key: Pick<Ed25519Key, 'publicKey'>): Record<string, unknown> | null {
  const decoded = decodeJwsUnverified(token);
  if (!decoded || decoded.header.alg !== 'EdDSA' || decoded.header.typ !== typ) return null;
  const [h, p, s] = token.split('.');
  try {
    return verify(null, Buffer.from(`${h}.${p}`), key.publicKey, Buffer.from(s, 'base64url')) ? decoded.payload : null;
  } catch {
    return null;
  }
}
