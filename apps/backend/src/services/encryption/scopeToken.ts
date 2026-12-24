import { decodeJwsUnverified, signEdJws, type Ed25519Key } from '@/services/edJws';
import { tokenSignKey } from '@/services/tokenSignKey';

/**
 * The backend's signed statement to the encryption service (header `x-scope-token`): which workspace (or
 * org) a request works in, who asks, and optionally which one call / canvas / recording / doc in it, or
 * which workspace login (`wsa`) it is for. The same header carries a user's own access token when the call
 * is made in that user's request (services/scopeHeaders.ts).
 * Only the deployment given TOKEN_SIGN_KEY (the backend's API pods) can sign; workers carry the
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
  /** The workspace login (auth_session_workspace_access.id) the work is for: another user's, or no request's. */
  wsa?: string;
  nbf: number;
  exp: number;
}

export type ScopeJobKind = 'call' | 'canvas' | 'recording' | 'doc';

export interface ScopeJob {
  kind: ScopeJobKind;
  id: string;
}

export type ScopeSigningKey = Ed25519Key;

export const SCOPE_TOKEN_HEADER = 'x-scope-token';

const BEFORE_MS = 60_000;
const AFTER_MS = 15 * 60_000;

/** The key that signs scope tokens (services/tokenSignKey.ts); null where TOKEN_SIGN_KEY is not set. */
export function scopeSigningKey(): ScopeSigningKey | null {
  return tokenSignKey();
}

/** Whether this deployment can sign scope tokens. */
export function canMintScopeTokens(): boolean {
  return scopeSigningKey() !== null;
}

/** `claims` as a compact JWS: `{ alg: 'EdDSA', typ: 'enc-scope' }`. */
export function signScopeToken(claims: ScopeClaims, signingKey: ScopeSigningKey): string {
  return signEdJws('enc-scope', { ...claims, ...(claims.job && { job: `${claims.job.kind}:${claims.job.id}` }) }, signingKey);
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
  if (!signingKey) throw new ScopeTokenError('TOKEN_SIGN_KEY is not set');
  if (!input.wid && !input.oid) throw new ScopeTokenError('A scope token needs a workspace or an org');
  const { runAt = now, ...rest } = input;
  const claims: ScopeClaims = {
    sub: rest.sub,
    ...(rest.wid && { wid: rest.wid }),
    ...(rest.oid && { oid: rest.oid }),
    ...(rest.ids?.length && { ids: rest.ids }),
    ...(rest.job && { job: rest.job }),
    ...(rest.wsa && { wsa: rest.wsa }),
    nbf: Math.floor((runAt - BEFORE_MS) / 1000),
    exp: Math.floor((runAt + AFTER_MS) / 1000),
  };
  return signScopeToken(claims, signingKey);
}

/** Header `typ` of a user's access token (services/jwtService.ts). */
export const ACCESS_TOKEN_TYP = 'xyne-access';

/** Whether `token` is a user's access token rather than a scope token, read without checking it. */
export function isAccessToken(token: string): boolean {
  return decodeJwsUnverified(token)?.header.typ === ACCESS_TOKEN_TYP;
}

/**
 * The workspace a token names, read without checking it (the service it is sent to checks): a scope
 * token's `wid`, an access token's `workspaceId`.
 */
export function scopeTokenWorkspace(token: string): string | undefined {
  const decoded = decodeJwsUnverified(token);
  if (!decoded) return undefined;
  const wid = decoded.header.typ === ACCESS_TOKEN_TYP ? decoded.payload.workspaceId : decoded.payload.wid;
  return typeof wid === 'string' ? wid : undefined;
}
