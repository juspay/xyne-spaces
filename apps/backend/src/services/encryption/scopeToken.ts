import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { config } from '@/config/env';

/**
 * The backend's signed statement to the encryption service (header `x-enc-scope`): which workspace (or
 * org) a request works in, who asks, and optionally which one call / canvas / recording / doc in it.
 * Only the deployment given ENC_SCOPE_SIGNING_KEY (the backend's API pods) can sign; workers carry the
 * token their job was queued with (see queues/jobScopeHooks.ts, services/scopeHeaders.ts).
 *
 * A token is usable from one minute before the work is due until fifteen minutes after (`runAt`: now for
 * a direct call, the run time for a queued job). Never cache one: sign right before it is sent, or when
 * the job it travels with is queued.
 */
export interface ScopeClaims {
  /** Who asks: `user:<id>`, `service`, or `job:<queue>` for queued work. */
  sub: string;
  /** The workspace the work is for. Org routes name `oid`; a workspace token may name its org too. */
  wid?: string;
  oid?: string;
  /** The records the work is about, for the audit log only. */
  ids?: string[];
  /** The one call / canvas / recording / doc the token is limited to, when known. */
  job?: ScopeJob;
  nbf: number;
  exp: number;
}

export type ScopeJobKind = 'call' | 'canvas' | 'recording' | 'doc';

export interface ScopeJob {
  kind: ScopeJobKind;
  id: string;
}

export interface ScopeSigningKey {
  version: string;
  key: KeyObject;
}

export const SCOPE_TOKEN_HEADER = 'x-enc-scope';

const BEFORE_MS = 60_000;
const AFTER_MS = 15 * 60_000;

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

let configured: { spec: string; key: ScopeSigningKey | null } | undefined;

/** The key ENC_SCOPE_SIGNING_KEY sets, parsed once; null when it is not set. */
export function scopeSigningKey(): ScopeSigningKey | null {
  const spec = config.internal.encryptionScopeSigningKey;
  if (configured?.spec !== spec) configured = { spec, key: parseScopeSigningKey(spec) };
  return configured.key;
}

/** Whether this deployment can sign scope tokens. */
export function canMintScopeTokens(): boolean {
  return scopeSigningKey() !== null;
}

/** `claims` as a compact JWS: EdDSA, `kid` = the key's version. */
export function signScopeToken(claims: ScopeClaims, signingKey: ScopeSigningKey): string {
  const header = base64url(JSON.stringify({ alg: 'EdDSA', typ: 'enc-scope', kid: signingKey.version }));
  const payload = base64url(JSON.stringify({ ...claims, ...(claims.job && { job: `${claims.job.kind}:${claims.job.id}` }) }));
  const signature = sign(null, Buffer.from(`${header}.${payload}`), signingKey.key);
  return `${header}.${payload}.${base64url(signature)}`;
}

/** Thrown when a request has no workspace scope, or names another workspace than its context or job. */
export class ScopeTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScopeTokenError';
  }
}

export type MintInput = Omit<ScopeClaims, 'nbf' | 'exp'> & {
  /** When the work is due (epoch ms). Default: now. */
  runAt?: number;
};

/** A token for `input`, usable from one minute before `runAt` until fifteen minutes after. */
export function mintScopeToken(input: MintInput, now: number = Date.now()): string {
  const signingKey = scopeSigningKey();
  if (!signingKey) throw new ScopeTokenError('ENC_SCOPE_SIGNING_KEY is not set');
  if (!input.wid && !input.oid) throw new ScopeTokenError('A scope token needs a workspace or an org');
  const { runAt = now, ...rest } = input;
  const claims: ScopeClaims = {
    sub: rest.sub,
    ...(rest.wid && { wid: rest.wid }),
    ...(rest.oid && { oid: rest.oid }),
    ...(rest.ids?.length && { ids: rest.ids }),
    ...(rest.job && { job: rest.job }),
    nbf: Math.floor((runAt - BEFORE_MS) / 1000),
    exp: Math.floor((runAt + AFTER_MS) / 1000),
  };
  return signScopeToken(claims, signingKey);
}

/** The workspace a token names, read without checking it (the encryption service checks). */
export function scopeTokenWorkspace(token: string): string | undefined {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { wid?: unknown };
    return typeof payload.wid === 'string' ? payload.wid : undefined;
  } catch {
    return undefined;
  }
}
