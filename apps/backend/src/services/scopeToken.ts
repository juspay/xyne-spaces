/**
 * Workspace scope tokens: a compact JWS (EdDSA, `typ` `enc-scope`) the backend attaches to its internal
 * service calls, saying which workspace (or org) the work is for. Only deployments given
 * `ENC_SCOPE_SIGNING_KEY` (the API pods) can make one; anything else only carries one it was handed.
 *
 * A token is usable from one minute before the work is due until fifteen minutes after (`runAt`: now
 * for a direct call, the run time for a queued job). Never cache one: sign right before it is sent,
 * or when the job it travels with is queued.
 */
import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { config } from '@/config/env';

export const SCOPE_TOKEN_HEADER = 'x-enc-scope';

const BEFORE_MS = 60_000;
const AFTER_MS = 15 * 60_000;

export type ScopeJobKind = 'call' | 'canvas' | 'recording' | 'doc';

export type ScopeClaims = {
  /** The workspace the work is for. Exactly one of `wid` / `oid` names the scope; `oid` may come with `wid`. */
  wid?: string;
  oid?: string;
  /** Who asks: `user:<id>`, or `job:<queue>` for queued work. */
  sub: string;
  /** The records the work is about, for the audit log only. */
  ids?: string[];
  /** The one call / canvas / recording / doc the token is limited to, when known. */
  job?: { kind: ScopeJobKind; id: string };
  /** When the work is due (epoch ms). Default: now. */
  runAt?: number;
};

// PKCS#8 DER prefix of an Ed25519 private key; the 32-byte seed follows it.
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

let cached: { seed: string; key: KeyObject } | undefined;

function signingKey(): KeyObject | undefined {
  const seed = config.internal.scopeSigningKey;
  if (!seed) return undefined;
  if (cached?.seed !== seed) {
    if (!/^[0-9a-fA-F]{64}$/.test(seed)) throw new Error('ENC_SCOPE_SIGNING_KEY must be 64 hexadecimal characters (an Ed25519 seed)');
    const der = Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(seed, 'hex')]);
    cached = { seed, key: createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }) };
  }
  return cached.key;
}

/** Whether this deployment can sign scope tokens (the API pods). */
export function canMintScopeTokens(): boolean {
  return Boolean(config.internal.scopeSigningKey);
}

const b64url = (data: string | Buffer) => Buffer.from(data).toString('base64url');

export function mintScopeToken(claims: ScopeClaims, now: number = Date.now()): string {
  const key = signingKey();
  if (!key) throw new Error('This deployment holds no scope signing key');
  if (!claims.wid && !claims.oid) throw new Error('A scope token needs a workspace or an org');
  const runAt = claims.runAt ?? now;
  const payload: Record<string, unknown> = {
    sub: claims.sub,
    ...(claims.wid ? { wid: claims.wid } : {}),
    ...(claims.oid ? { oid: claims.oid } : {}),
    ...(claims.ids?.length ? { ids: claims.ids } : {}),
    ...(claims.job ? { job: `${claims.job.kind}:${claims.job.id}` } : {}),
    nbf: Math.floor((runAt - BEFORE_MS) / 1000),
    exp: Math.floor((runAt + AFTER_MS) / 1000),
  };
  const header = b64url(JSON.stringify({ alg: 'EdDSA', typ: 'enc-scope', kid: String(config.internal.scopeKeyVersion) }));
  const signed = `${header}.${b64url(JSON.stringify(payload))}`;
  return `${signed}.${b64url(sign(null, Buffer.from(signed), key))}`;
}

/** The workspace a token names, read without checking it (the receiving service checks). */
export function scopeTokenWorkspace(token: string): string | undefined {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { wid?: unknown };
    return typeof payload.wid === 'string' ? payload.wid : undefined;
  } catch {
    return undefined;
  }
}
