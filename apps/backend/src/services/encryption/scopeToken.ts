import { createHash, createPrivateKey, randomUUID, sign, type KeyObject } from 'node:crypto';
import { config } from '@/config/env';
import { getContextOrNull } from '@/database/tenant/context';

/** What a scope token's work is about: the whole workspace, or one call, canvas or recording in it. */
export type ScopeJobType = 'workspace' | 'call' | 'canvas' | 'recording';

/**
 * The backend's signed statement to the encryption service about one request (header `x-enc-scope`):
 * who asks (`sub`), for which workspace (`wid`) and which call / canvas / recording in it (`jobType`,
 * `jobId`), on which route (`op`), for exactly this body (`bodyHash`), until `exp`.
 */
export interface ScopeClaims {
  id: string;
  sub: string;
  wid: string;
  jobType: ScopeJobType;
  jobId?: string;
  op: string;
  bodyHash: string;
  iat: number;
  exp: number;
}

export interface ScopeSigningKey {
  version: string;
  key: KeyObject;
}

export const SCOPE_TOKEN_HEADER = 'x-enc-scope';
export const SCOPE_TOKEN_TTL_SECONDS = 60;

// PKCS#8 wrapping of a raw 32-byte Ed25519 seed (RFC 8410).
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

function base64url(value: Buffer | string): string {
  return Buffer.from(value).toString('base64url');
}

/** Parses `<version>:<64 hex seed>` (ENC_SCOPE_SIGNING_KEY); null when empty. */
export function parseScopeSigningKey(spec: string): ScopeSigningKey | null {
  if (!spec) return null;
  const [version, seed] = spec.split(':');
  const key = createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(seed, 'hex')]), format: 'der', type: 'pkcs8' });
  return { version, key };
}

let configuredKey: ScopeSigningKey | null = null;

/** The key ENC_SCOPE_SIGNING_KEY sets, parsed once; null when it is not set. */
export function scopeSigningKey(): ScopeSigningKey | null {
  configuredKey ??= parseScopeSigningKey(config.internal.encryptionScopeSigningKey);
  return configuredKey;
}

/** sha256 of the exact body text the request sends, base64url. */
export function scopeBodyHash(body: string): string {
  return createHash('sha256').update(body, 'utf8').digest('base64url');
}

/** `claims` as a compact JWS: EdDSA, `kid` = the key's version. */
export function signScopeToken(claims: ScopeClaims, signingKey: ScopeSigningKey): string {
  const header = base64url(JSON.stringify({ alg: 'EdDSA', typ: 'enc-scope', kid: signingKey.version }));
  const payload = base64url(JSON.stringify(claims));
  const signature = sign(null, Buffer.from(`${header}.${payload}`), signingKey.key);
  return `${header}.${payload}.${base64url(signature)}`;
}

/** The call / canvas / recording a request's work is about; none for the workspace as a whole. */
export interface ScopeJob {
  jobType: Exclude<ScopeJobType, 'workspace'>;
  jobId: string;
}

/** Thrown when a request to the encryption service has no workspace scope, or names another workspace. */
export class ScopeTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScopeTokenError';
  }
}

/**
 * The scope token for one request to the encryption service: route `op` with exactly `body`. The
 * workspace is the one this work runs in (the tenant context: the logged-in user's, or the
 * `asService` / `inWorkspace` scope a worker opened), never a value passed in. `namedWorkspace` is the
 * workspace the request body names: a different one throws, as does work outside any workspace.
 */
export function mintScopeToken(op: string, body: string, namedWorkspace?: string, job?: ScopeJob): string {
  const signingKey = scopeSigningKey();
  if (!signingKey) throw new ScopeTokenError('ENC_SCOPE_SIGNING_KEY is not set');
  const ctx = getContextOrNull();
  if (!ctx || ctx.actor === 'system' || !ctx.workspaceId) {
    throw new ScopeTokenError(`${op}: no workspace scope (the call runs outside a user, service or workspace context)`);
  }
  if (namedWorkspace !== undefined && namedWorkspace !== ctx.workspaceId) {
    throw new ScopeTokenError(`${op}: the request names another workspace than the one this work runs in`);
  }
  const iat = Math.floor(Date.now() / 1000);
  return signScopeToken(
    {
      id: randomUUID(),
      sub: `${ctx.actor}:${ctx.userId}`,
      wid: ctx.workspaceId,
      jobType: job?.jobType ?? 'workspace',
      ...(job && { jobId: job.jobId }),
      op,
      bodyHash: scopeBodyHash(body),
      iat,
      exp: iat + SCOPE_TOKEN_TTL_SECONDS,
    },
    signingKey,
  );
}
