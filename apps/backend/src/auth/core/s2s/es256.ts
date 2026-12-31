/**
 * ES256 JWT helpers for the Spaces ⇄ Claw trust boundary (node:crypto, synchronous).
 *
 * One Spaces key pair signs everything Spaces vouches for to Claw (CLAW_DELEGATION_PRIVATE_KEY):
 *   - delegation tokens for claw-auth        aud "xyne-claw-auth"
 *   - agent access tokens for Spaces itself  aud "xyne-spaces-api", typ "claw-agent+jwt"
 *   - event tokens on outbound events        aud "xyne-claw-auth",  typ "claw-event+jwt"
 *   - bot notes, handed back to Spaces       aud "xyne-spaces-api", typ "claw-bot-note+jwt"
 * claw-auth signs its own service assertions with a key Spaces never holds
 * (CLAW_SERVICE_PUBLIC_KEYS here, private half in claw-auth). Calls to y-sweet have their own
 * pair (Y_SWEET_BACKEND_PRIVATE_KEY), and so do calls to the encryption service
 * (SERVICE_SIGNING_KEY; its kid is derived from the public key, signingKeyId) and to the mTLS service
 * (MTLS_SPACES_PRIVATE_KEY).
 */

import { createHash, createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'crypto';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';

export const SPACES_ISSUER = 'xyne-spaces';
export const CLAW_AUTH_AUDIENCE = 'xyne-claw-auth';
/** Claw's data plane (xyne-claw-encryption): Spaces' vouches it checks itself, not claw-auth. */
export const DATA_PLANE_AUDIENCE = 'xyne-claw-data-plane';
export const DATA_PLANE_ISSUER = 'xyne-claw-data-plane';
export const SPACES_API_AUDIENCE = 'xyne-spaces-api';
export const CLAW_AUTH_ISSUER = 'xyne-claw-auth';
/** An event delivered to an agent principal (events.ts); also proof of a live interaction. */
export const CLAW_EVENT_TYP = 'claw-event+jwt';
/** Tokens Spaces issues to be handed back to Spaces itself (renewal, agent session). */

export type JwtPayload = Record<string, unknown> & { iat?: number; exp?: number };

function b64url(input: Buffer | string): string {
  return (typeof input === 'string' ? Buffer.from(input, 'utf8') : input).toString('base64url');
}

type Signer = { pem: string; key: KeyObject | null; publicKey: KeyObject | null; kid?: string };
const signerCache = new Map<string, Signer>();

/** Parse a P-256 private key (cached per env var). */
function parseSigner(name: string, raw: string): Signer {
  const pem = raw.replace(/\\n/g, '\n').trim();
  const hit = signerCache.get(name);
  if (hit?.pem === pem) return hit;
  let key: KeyObject | null = null;
  let publicKey: KeyObject | null = null;
  if (pem) {
    try {
      const parsed = createPrivateKey(pem);
      if (parsed.asymmetricKeyType === 'ec' && parsed.asymmetricKeyDetails?.namedCurve === 'prime256v1') {
        key = parsed;
        publicKey = createPublicKey(parsed);
      } else {
        logger.error(`[ClawJwt] ${name} must be an EC P-256 key; signing with it is disabled`);
      }
    } catch (error) {
      logger.error(`[ClawJwt] ${name} could not be parsed; signing with it is disabled`, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const signer = { pem, key, publicKey };
  signerCache.set(name, signer);
  return signer;
}

function loadSigner(): Signer {
  return parseSigner('CLAW_DELEGATION_PRIVATE_KEY', config.xyneClaw.delegationPrivateKey);
}

/** Spaces' signing key id (kid header). */
export function spacesKeyId(): string {
  return config.xyneClaw.delegationKeyId || 'spaces-1';
}

/** True when Spaces can sign (CLAW_DELEGATION_PRIVATE_KEY is a valid P-256 key). */
export function spacesCanSign(): boolean {
  return loadSigner().key !== null;
}

/** Sign `payload` with Spaces' key. Returns undefined when no key is configured. */
export function signSpacesJwt(payload: JwtPayload, typ = 'JWT'): string | undefined {
  const { key } = loadSigner();
  if (!key) return undefined;
  return signEs256(payload, key, spacesKeyId(), typ);
}

/** Sign a call to y-sweet with the key used only for y-sweet. Returns undefined when it isn't configured. */
export function signYSweetJwt(payload: JwtPayload, typ: string): string | undefined {
  const { key } = parseSigner('Y_SWEET_BACKEND_PRIVATE_KEY', config.ysweet.backendPrivateKey);
  return key ? signEs256(payload, key, config.ysweet.backendKeyId || 'spaces-ysweet-1', typ) : undefined;
}

/** True when Spaces can sign its calls to the mTLS service and check the calls from it. */
export function mtlsKeysReady(): boolean {
  const { key } = parseSigner('MTLS_SPACES_PRIVATE_KEY', config.mtlsService.spacesPrivateKey);
  return key !== null && keySet('MTLS_SERVICE_PUBLIC_KEYS', config.mtlsService.servicePublicKeys || '').size > 0;
}

/** Sign a call to the mTLS service with the key used only for it. Returns undefined when it isn't configured. */
export function signMtlsJwt(payload: JwtPayload, typ: string): string | undefined {
  const { key } = parseSigner('MTLS_SPACES_PRIVATE_KEY', config.mtlsService.spacesPrivateKey);
  return key ? signEs256(payload, key, config.mtlsService.spacesKeyId || 'spaces-mtls-1', typ) : undefined;
}

/**
 * A P-256 public key's id: base64url (no padding) of SHA-256 over its uncompressed point (0x04 || X || Y).
 * Anyone holding the public key computes the same id, so it is never configured.
 */
export function signingKeyId(publicKey: KeyObject): string {
  const { x, y } = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from([0x04]), Buffer.from(x as string, 'base64url'), Buffer.from(y as string, 'base64url')]);
  return createHash('sha256').update(point).digest('base64url');
}

/**
 * Sign a call to the encryption service with this pod's key used only for it (SERVICE_SIGNING_KEY; each pod
 * has its own pair), under the kid derived from its public key (computed once per key). Returns undefined
 * when the key isn't configured.
 */
export function signEncryptionJwt(payload: JwtPayload, typ: string): string | undefined {
  const signer = parseSigner('SERVICE_SIGNING_KEY', config.internal.serviceSigningKey);
  if (!signer.key || !signer.publicKey) return undefined;
  if (!signer.kid) signer.kid = signingKeyId(signer.publicKey);
  return signEs256(payload, signer.key, signer.kid, typ);
}

/** A signed body's hash (`bh`): SHA-256 of its exact bytes, hex. */
export function bodyHash(body: string | Uint8Array): string {
  return createHash('sha256').update(body).digest('hex');
}

export function signEs256(payload: JwtPayload, key: KeyObject, kid: string, typ = 'JWT'): string {
  // signing algorithm is ECDSA on P-256 with SHA-256 only this algo should be used
  const header = { alg: 'ES256', typ, kid };
  // this is input that we are about to sign both header and payload
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  // JWS ES256 wants the raw r||s signature, not DER.
  // hash the input with SHA-256 so it becomes 256 bits then sign the 32-byte hash with the P-256 private key
  const signature = sign('sha256', Buffer.from(signingInput), { key, dsaEncoding: 'ieee-p1363' });
  return `${signingInput}.${b64url(signature)}`;
}

export type VerifyFailure = 'malformed' | 'unknown-key' | 'bad-signature' | 'bad-claims' | 'expired' | 'lifetime-too-long';

export interface VerifyOptions {
  issuer: string;
  audience: string;
  typ?: string;
  /** Upper bound on exp - iat, in seconds. */
  maxLifetimeSeconds: number;
  clockToleranceSeconds?: number;
}

/**
 * Verify an ES256 JWT. `resolveKey` maps the header kid to a public key.
 * Requires iss, aud, iat, exp; rejects tokens whose lifetime exceeds the bound.
 */
export function verifyEs256(
  token: unknown,
  resolveKey: (kid: string) => KeyObject | undefined,
  opts: VerifyOptions
): { header: Record<string, unknown>; payload: JwtPayload } | VerifyFailure {
  if (typeof token !== 'string') return 'malformed';
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts.some((p) => !p)) return 'malformed';
  const [h, p, s] = parts as [string, string, string];
  let header: Record<string, unknown>;
  let payload: JwtPayload;
  try {
    header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
  } catch {
    return 'malformed';
  }
  if (!header || typeof header !== 'object' || !payload || typeof payload !== 'object') return 'malformed';
  if (header.alg !== 'ES256') return 'malformed';
  if (opts.typ && header.typ !== opts.typ) return 'bad-claims';
  const kid = typeof header.kid === 'string' ? header.kid : '';
  const key = kid ? resolveKey(kid) : undefined;
  if (!key) return 'unknown-key';
  const ok = verify('sha256', Buffer.from(`${h}.${p}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
  if (!ok) return 'bad-signature';

  const tolerance = opts.clockToleranceSeconds ?? 30;
  const now = Math.floor(Date.now() / 1000);
  if (payload.iss !== opts.issuer) return 'bad-claims';
  const aud = payload.aud;
  if (!(aud === opts.audience || (Array.isArray(aud) && aud.includes(opts.audience)))) return 'bad-claims';
  if (typeof payload.iat !== 'number' || typeof payload.exp !== 'number') return 'bad-claims';
  if (payload.exp + tolerance <= now) return 'expired';
  if (payload.iat - tolerance > now) return 'bad-claims';
  if (payload.exp - payload.iat > opts.maxLifetimeSeconds) return 'lifetime-too-long';
  return { header, payload };
}

/**
 * Resolver for tokens Spaces signed itself: the current key, or one of
 * CLAW_DELEGATION_PUBLIC_KEYS = {"<kid>":"<SPKI PEM>"}, its other keys during a rotation.
 */
export function spacesPublicKey(kid: string): KeyObject | undefined {
  const { publicKey } = loadSigner();
  if (publicKey && kid === spacesKeyId()) return publicKey;
  return keySet('CLAW_DELEGATION_PUBLIC_KEYS', config.xyneClaw.delegationPublicKeys || '').get(kid);
}

const keySetCache = new Map<string, { raw: string; keys: Map<string, KeyObject> }>();

/** Parse a {"<kid>":"<SPKI PEM>"} map of P-256 public keys (cached per env var). */
function keySet(name: string, raw: string): Map<string, KeyObject> {
  const hit = keySetCache.get(name);
  if (hit?.raw === raw) return hit.keys;
  const keys = new Map<string, KeyObject>();
  try {
    const parsed = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};
    for (const [k, pem] of Object.entries(parsed)) {
      if (typeof pem !== 'string') continue;
      try {
        const pub = createPublicKey(pem.replace(/\\n/g, '\n'));
        if (pub.asymmetricKeyType === 'ec' && pub.asymmetricKeyDetails?.namedCurve === 'prime256v1') keys.set(k, pub);
      } catch {
        logger.error(`[ClawJwt] ${name} entry could not be parsed`, { kid: k });
      }
    }
  } catch {
    logger.error(`[ClawJwt] ${name} is not valid JSON`);
  }
  keySetCache.set(name, { raw, keys });
  return keys;
}

/** Resolver for claw-auth's service assertions: CLAW_SERVICE_PUBLIC_KEYS = {"<kid>":"<SPKI PEM>"}. */
export function clawServicePublicKey(kid: string): KeyObject | undefined {
  return keySet('CLAW_SERVICE_PUBLIC_KEYS', config.xyneClaw.servicePublicKeys || '').get(kid);
}

/** Resolver for the xyne-claw runtime's service assertions: CLAW_RUNTIME_PUBLIC_KEYS. */
export function clawRuntimePublicKey(kid: string): KeyObject | undefined {
  return keySet('CLAW_RUNTIME_PUBLIC_KEYS', config.xyneClaw.runtimePublicKeys || '').get(kid);
}

/** Resolver for what Claw's data plane signs for Spaces (job tickets, auth/core/tokens/botNote.ts): CLAW_DATA_PLANE_PUBLIC_KEYS. */
export function dataPlanePublicKey(kid: string): KeyObject | undefined {
  return keySet('CLAW_DATA_PLANE_PUBLIC_KEYS', config.xyneClaw.dataPlanePublicKeys || '').get(kid);
}

/** Resolver for the encryption service's service assertions: ENCRYPTION_SERVICE_PUBLIC_KEYS. */
export function encryptionServicePublicKey(kid: string): KeyObject | undefined {
  return keySet('ENCRYPTION_SERVICE_PUBLIC_KEYS', config.internal.encryptionServicePublicKeys || '').get(kid);
}

/** Resolver for the call agent's service assertions: CALL_AGENT_PUBLIC_KEYS. */
export function callAgentPublicKey(kid: string): KeyObject | undefined {
  return keySet('CALL_AGENT_PUBLIC_KEYS', config.callAgentPublicKeys || '').get(kid);
}

/** Resolver for y-sweet's service assertions: Y_SWEET_SERVICE_PUBLIC_KEYS. */
export function ysweetPublicKey(kid: string): KeyObject | undefined {
  return keySet('Y_SWEET_SERVICE_PUBLIC_KEYS', config.ysweet.servicePublicKeys || '').get(kid);
}

/** Resolver for the mTLS service's service assertions: MTLS_SERVICE_PUBLIC_KEYS. */
export function mtlsServicePublicKey(kid: string): KeyObject | undefined {
  return keySet('MTLS_SERVICE_PUBLIC_KEYS', config.mtlsService.servicePublicKeys || '').get(kid);
}
