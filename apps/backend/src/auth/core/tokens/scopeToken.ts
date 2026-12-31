import { decodeJwsUnverified, signEdJws, type Ed25519Key } from '@/auth/core/tokens/edJws';
import { tokenSignKey, tokenVerifyKey, verifySignedToken } from '@/auth/core/tokens/tokenSignKey';

/**
 * The backend's signed statement to the services it calls (header `x-scope-token`): which workspace (or
 * org) a request works in, who asks, and optionally which workspace login (`wsa`) it is for. The same
 * header carries a user's own access token when the call is made in that user's request
 * (services/scopeHeaders.ts).
 * Only the deployment given SCOPE_TOKEN_SIGNING_KEY (the backend's API pods) can sign; workers carry the
 * token their job was queued with (see queues/jobScopeHooks.ts, services/scopeHeaders.ts).
 *
 * A scope token expires SCOPE_TOKEN_TTL_SECONDS after it is signed.
 */
export interface ScopeClaims {
  /** Who asks: `user:<id>`, `service`, or `job:<queue>` for queued work. */
  sub: string;
  /** The workspace the work is for. Org routes name `oid`; a workspace token may name its org too. */
  wid?: string;
  oid?: string;
  /** The workspace login (auth_session_workspace_access.id) the work is for: another user's, or no request's. */
  wsa?: string;
  /** When it was signed and when it expires, seconds since 1970. */
  iat: number;
  exp: number;
}

/** How long a scope token is good for: 30 days, longer than a job waits in its queue. */
export const SCOPE_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

export type ScopeSigningKey = Ed25519Key;

export const SCOPE_TOKEN_HEADER = 'x-scope-token';

/** Header `typ` of a scope token. */
export const SCOPE_TOKEN_TYP = 'enc-scope';

/** The key that signs scope tokens (auth/core/tokens/tokenSignKey.ts); null where SCOPE_TOKEN_SIGNING_KEY is not set. */
export function scopeSigningKey(): ScopeSigningKey | null {
  return tokenSignKey('scope');
}

/** Whether this deployment can sign scope tokens. */
export function canMintScopeTokens(): boolean {
  return scopeSigningKey() !== null;
}

/** `claims` as a compact JWS: `{ alg: 'EdDSA', typ: 'enc-scope' }`. */
export function signScopeToken(claims: ScopeClaims, signingKey: ScopeSigningKey): string {
  return signEdJws(SCOPE_TOKEN_TYP, claims, signingKey);
}

/** Thrown when a request has no workspace scope, or names another workspace than its context or job. */
export class ScopeTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScopeTokenError';
  }
}

export type MintInput = {
  sub: string;
  wid?: string;
  oid?: string;
  wsa?: string;
};

/** A token for `input`. Throws without a workspace. */
export function mintScopeToken(input: MintInput): string {
  const signingKey = scopeSigningKey();
  if (!signingKey) throw new ScopeTokenError('SCOPE_TOKEN_SIGNING_KEY is not set');
  if (!input.wid) throw new ScopeTokenError('A scope token needs a workspace');
  const iat = Math.floor(Date.now() / 1000);
  const claims: ScopeClaims = {
    sub: input.sub,
    ...(input.wid && { wid: input.wid }),
    ...(input.oid && { oid: input.oid }),
    ...(input.wsa && { wsa: input.wsa }),
    iat,
    exp: iat + SCOPE_TOKEN_TTL_SECONDS,
  };
  return signScopeToken(claims, signingKey);
}

/** Whether this deployment can verify scope tokens: it holds SCOPE_TOKEN_SIGNING_KEY or SCOPE_TOKEN_VERIFY_KEY. */
export function canVerifyScopeTokens(): boolean {
  return tokenVerifyKey('scope') !== null;
}

/**
 * The claims of `token` when it is a scope token this backend signed (signature and `typ` checked with
 * the public half of SCOPE_TOKEN_SIGNING_KEY, or SCOPE_TOKEN_VERIFY_KEY where only that is set) and has not expired;
 * null otherwise, and where neither key is set.
 */
export function verifyScopeToken(token: string): ScopeClaims | null {
  const payload = verifySignedToken('scope', token, SCOPE_TOKEN_TYP);
  if (!payload || typeof payload.sub !== 'string') return null;
  const { iat, exp } = payload;
  if (typeof iat !== 'number' || typeof exp !== 'number' || Math.floor(Date.now() / 1000) >= exp) return null;
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
  return {
    sub: payload.sub,
    ...(str(payload.wid) && { wid: str(payload.wid) }),
    ...(str(payload.oid) && { oid: str(payload.oid) }),
    ...(str(payload.wsa) && { wsa: str(payload.wsa) }),
    iat,
    exp,
  };
}

/** Header `typ` of a user's access token (auth/core/tokens/jwtService.ts). */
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

/** The org a scope token names (`oid`), read without checking it; undefined for an access token or none. */
export function scopeTokenOrg(token: string): string | undefined {
  const decoded = decodeJwsUnverified(token);
  if (!decoded || decoded.header.typ !== SCOPE_TOKEN_TYP) return undefined;
  const oid = decoded.payload.oid;
  return typeof oid === 'string' && oid ? oid : undefined;
}
