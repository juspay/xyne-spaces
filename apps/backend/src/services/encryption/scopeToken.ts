import { decodeJwsUnverified, signEdJws, type Ed25519Key } from '@/services/edJws';
import { tokenSignKey, tokenVerifyKey, verifyTokenWithPublicKey } from '@/services/tokenSignKey';
import { formatParent, parseParent, type Parent } from '@/services/scopeParent';

/**
 * The backend's signed statement to the services it calls (header `x-scope-token`): which workspace (or
 * org) a request works in, who asks, which one record the work is for (`parent`), and optionally which
 * workspace login (`wsa`) it is for. The same header carries a user's own access token when the call
 * is made in that user's request (services/scopeHeaders.ts).
 * Only the deployment given TOKEN_SIGNING_KEY (the backend's API pods) can sign; workers carry the
 * token their job was queued with, or one the backend derives from it for a child record
 * (see queues/jobScopeHooks.ts, services/scopeHeaders.ts).
 *
 * A scope token has no expiry: it is bound to its `parent` instead, and the service it is sent to
 * checks that what the request touches belongs to that parent.
 */
export interface ScopeClaims {
  /** Who asks: `user:<id>`, `service`, or `job:<queue>` for queued work. */
  sub: string;
  /** The workspace the work is for. Org routes name `oid`; a workspace token may name its org too. */
  wid?: string;
  oid?: string;
  /** The record the work is for, `kind:id` (services/scopeParent.ts). Every scope token names one. */
  parent: string;
  /** The workspace login (auth_session_workspace_access.id) the work is for: another user's, or no request's. */
  wsa?: string;
}

export type ScopeSigningKey = Ed25519Key;

export const SCOPE_TOKEN_HEADER = 'x-scope-token';

/** Header `typ` of a scope token. */
export const SCOPE_TOKEN_TYP = 'enc-scope';

/** The key that signs scope tokens (services/tokenSignKey.ts); null where TOKEN_SIGNING_KEY is not set. */
export function scopeSigningKey(): ScopeSigningKey | null {
  return tokenSignKey();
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
  /** The record the work is for. Required. */
  parent: Parent;
  wsa?: string;
};

/** A token for `input`. Throws without a parent, or without a workspace or an org. */
export function mintScopeToken(input: MintInput): string {
  const signingKey = scopeSigningKey();
  if (!signingKey) throw new ScopeTokenError('TOKEN_SIGNING_KEY is not set');
  if (!input.wid && !input.oid) throw new ScopeTokenError('A scope token needs a workspace or an org');
  if (!input.parent?.kind || !input.parent.id) throw new ScopeTokenError('A scope token needs a parent');
  const claims: ScopeClaims = {
    sub: input.sub,
    ...(input.wid && { wid: input.wid }),
    ...(input.oid && { oid: input.oid }),
    parent: formatParent(input.parent),
    ...(input.wsa && { wsa: input.wsa }),
  };
  return signScopeToken(claims, signingKey);
}

/** The parent a scope token names, read without checking it; null for an access token or a malformed one. */
export function scopeTokenParent(token: string): Parent | null {
  const decoded = decodeJwsUnverified(token);
  if (!decoded || decoded.header.typ !== SCOPE_TOKEN_TYP) return null;
  const parent = decoded.payload.parent;
  return typeof parent === 'string' ? parseParent(parent) : null;
}

/** Whether this deployment can verify scope tokens: it holds TOKEN_SIGNING_KEY or TOKEN_VERIFY_KEY. */
export function canVerifyScopeTokens(): boolean {
  return tokenVerifyKey() !== null;
}

/**
 * The claims of `token` when it is a scope token this backend signed (signature and `typ` checked with
 * the public half of TOKEN_SIGNING_KEY, or TOKEN_VERIFY_KEY where only that is set) and names a parent;
 * null otherwise, and where neither key is set.
 */
export function verifyScopeToken(token: string): ScopeClaims | null {
  const payload = verifyTokenWithPublicKey(token, SCOPE_TOKEN_TYP);
  if (!payload || typeof payload.sub !== 'string' || typeof payload.parent !== 'string') return null;
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
  return {
    sub: payload.sub,
    parent: payload.parent,
    ...(str(payload.wid) && { wid: str(payload.wid) }),
    ...(str(payload.oid) && { oid: str(payload.oid) }),
    ...(str(payload.wsa) && { wsa: str(payload.wsa) }),
  };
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

/** The org a scope token names (`oid`), read without checking it; undefined for an access token or none. */
export function scopeTokenOrg(token: string): string | undefined {
  const decoded = decodeJwsUnverified(token);
  if (!decoded || decoded.header.typ !== SCOPE_TOKEN_TYP) return undefined;
  const oid = decoded.payload.oid;
  return typeof oid === 'string' && oid ? oid : undefined;
}
