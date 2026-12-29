/**
 * The headers that say which workspace an internal service call is for: one token in `x-scope-token`.
 *
 * 1. Inside a job or an internal hop (`runWithJobScope`), the token it carries, in every process: a call for
 *    another workspace than the token's throws. A call that names another record (`target.parent`) than the
 *    running scope token's gets a token for that record instead, in the token's workspace: signed here where the
 *    key is, else derived from the running token by the backend (services/deriveScopeToken.ts, async only:
 *    `scopeTokenForAsync` / `scopeHeadersForAsync`; the sync calls take only one already derived).
 * 2. In a user's request, that user's own access token (`req.authToken`), when the call is for the request's
 *    workspace, names no other login, and the token has more than a minute left: nothing is signed. Otherwise
 *    (another workspace, a token about to expire) the call goes on to 3.
 * 3. Otherwise a deployment that can sign (the backend) signs a scope token: provisioning (`explicit`),
 *    org-wide calls, calls for a workspace login (`workspaceAccessId`: another user's, as a socket push), and
 *    calls with no user request. The workspace is the context's; `target.workspaceId` is used only when there
 *    is no context, and naming a different workspace than the context throws. Every signed token names the
 *    record the call is for (`parent`): `target.parent`, else the running job's, else the workspace being
 *    provisioned (`explicit`) or the org (org-wide calls). A call with none of these throws: pass `parent`.
 *
 * `noUserToken` calls (writes to the search index) never send a user's access token, from 2 or forwarded in 1, when
 * a token can be signed here for a record (`target.parent`, else the running job's): they go to 3. With no record to
 * name, or where nothing can be signed, they send what any other call would.
 *
 * A call with no token to send throws.
 */
import { currentRequest, currentWorkspaceId, getContextOrNull } from '@/database/tenant/context';
import { decodeJwsUnverified } from '@/services/edJws';
import {
  canMintScopeTokens,
  isAccessToken,
  mintScopeToken,
  SCOPE_TOKEN_HEADER,
  scopeTokenParent,
  scopeTokenWorkspace,
  ScopeTokenError,
  verifyScopeToken,
} from '@/services/encryption/scopeToken';
import { cachedDerivedScopeToken, deriveScopeToken } from '@/services/deriveScopeToken';
import { currentJobParent, currentJobQueue, currentJobScopeToken } from '@/services/scopeContext';
import { formatParent, type Parent } from '@/services/scopeParent';

export type ScopeTarget = {
  workspaceId?: string;
  orgId?: string;
  /** The call is for `workspaceId` whatever the context (provisioning a workspace that is being made). */
  explicit?: boolean;
  /**
   * The workspace login (auth_session_workspace_access.id) the call is for, when it is not the request's own
   * user: the token is signed for it (`wsa`), in the context's workspace unless `workspaceId` names it.
   */
  workspaceAccessId?: string;
  /**
   * The record the call is for (a socket push: the pushed message, notification, ...), when a token is signed
   * here. Default: the running job's parent; then the workspace for `explicit` calls, the org for org-wide ones.
   */
  parent?: Parent;
  /**
   * The call never sends a user's access token (the request's, or one forwarded by an internal hop) when a token can
   * be signed here for `parent` or the running job's parent: it is signed instead. With neither, it is sent as before.
   */
  noUserToken?: boolean;
};

/** The target, for an error message (ids only). */
function describe(target: ScopeTarget): string {
  const parts = [
    target.workspaceId && `workspace ${target.workspaceId}`,
    target.orgId && `org ${target.orgId}`,
    target.workspaceAccessId && `login ${target.workspaceAccessId}`,
    target.parent && `parent ${formatParent(target.parent)}`,
    target.explicit && 'explicit',
  ].filter(Boolean);
  const queue = currentJobQueue();
  return `${parts.join(', ') || 'no target'}${queue ? ` (in ${queue})` : ''}`;
}

/** A request's access token is sent only with more than this left before it expires; else a token is signed. */
const ACCESS_TOKEN_MIN_LIFETIME_MS = 60_000;

/** Whether `token` (read without checking it) expires within ACCESS_TOKEN_MIN_LIFETIME_MS. A token with no `exp` does not. */
function expiresSoon(token: string): boolean {
  const exp = decodeJwsUnverified(token)?.payload.exp;
  return typeof exp === 'number' && exp * 1000 - Date.now() <= ACCESS_TOKEN_MIN_LIFETIME_MS;
}

/** What a call sends: a token, or one the backend must derive from the running token for `parent`. */
type Plan = { token: string } | { derive: { from: string; parent: Parent } };

/**
 * A token for `child`, signed here from the running scope token: in its workspace, with its org and `sub`. Only for
 * a running token this backend signed, for a workspace; never for an org, nor for another workspace than the token's.
 */
function signedForChild(running: string, child: Parent): string {
  const claims = verifyScopeToken(running);
  if (!claims?.wid) {
    throw new ScopeTokenError(`No token for ${formatParent(child)} can be signed from the running token: it does not verify, or names no workspace`);
  }
  if (child.kind === 'org' || (child.kind === 'workspace' && child.id !== claims.wid)) {
    throw new ScopeTokenError(`No token for ${formatParent(child)} can be signed from a running token for workspace ${claims.wid}`);
  }
  return mintScopeToken({ wid: claims.wid, oid: claims.oid, sub: claims.sub, parent: child });
}

/** What the call to `target` sends, or undefined when there is none (see the steps above). */
function planScopeToken(target: ScopeTarget): Plan | undefined {
  const canMint = canMintScopeTokens();
  const orgOnly = target.orgId !== undefined && !target.workspaceId;
  const signed = Boolean(target.explicit || orgOnly || target.workspaceAccessId);
  // A user's access token gives way to a token signed here, for a call that asks so and names (or runs for) a record
  // in a known workspace.
  const signWorkspace = target.explicit ? target.workspaceId : (currentWorkspaceId() ?? target.workspaceId);
  const userTokenBarred = Boolean(target.noUserToken && canMint && signWorkspace && (target.parent ?? currentJobParent()));
  // 1. A forwarded token, of either kind. Provisioning, org-wide and workspace-login calls are signed for
  //    what they name where the key is.
  const forwarded = canMint && signed ? undefined : currentJobScopeToken();
  if (forwarded) {
    const wid = scopeTokenWorkspace(forwarded);
    if (target.workspaceId && wid && wid !== target.workspaceId) {
      throw new ScopeTokenError(`The call names workspace ${target.workspaceId}, the forwarded token is for ${wid}`);
    }
    // An access token names no record: it goes as is, unless the call bars it (then signed in 3). A scope token goes as
    // is only for its own record.
    const child = target.parent;
    if (isAccessToken(forwarded)) {
      if (!userTokenBarred) return { token: forwarded };
    } else if (!child) {
      return { token: forwarded };
    } else {
      const own = scopeTokenParent(forwarded);
      if (own && formatParent(own) === formatParent(child)) return { token: forwarded };
      return canMint ? { token: signedForChild(forwarded, child) } : { derive: { from: forwarded, parent: child } };
    }
  }
  // 2. The request's own user token, for the request's workspace and with time left; anything else is signed below.
  const userToken = signed || userTokenBarred ? undefined : currentRequest()?.authToken;
  if (userToken && !expiresSoon(userToken)) {
    const tokenWorkspace = scopeTokenWorkspace(userToken);
    const context = currentWorkspaceId();
    const namesOther = Boolean(target.workspaceId && tokenWorkspace && target.workspaceId !== tokenWorkspace);
    // A scope opened for another workspace inside the request is signed for below.
    if (!namesOther && (!context || context === tokenWorkspace)) return { token: userToken };
  }
  // 3. A scope token, signed here.
  if (!canMint) return undefined;
  const context = target.explicit ? null : currentWorkspaceId();
  if (context && target.workspaceId && context !== target.workspaceId) {
    throw new ScopeTokenError(`The call names workspace ${target.workspaceId}, the context is ${context}`);
  }
  const wid = context ?? target.workspaceId;
  if (!wid && !target.orgId) return undefined;
  const parent: Parent | undefined =
    target.parent ??
    currentJobParent() ??
    (target.explicit && wid ? { kind: 'workspace', id: wid } : orgOnly && target.orgId ? { kind: 'org', id: target.orgId } : undefined);
  if (!parent) {
    throw new ScopeTokenError(`No parent record for the call to ${describe(target)}: pass target.parent`);
  }
  const userId = getContextOrNull()?.userId;
  const sub = userId ? `user:${userId}` : 'service';
  return { token: mintScopeToken({ wid, oid: target.orgId, sub, parent, ...(target.workspaceAccessId && { wsa: target.workspaceAccessId }) }) };
}

/**
 * The token for a call to `target`, or undefined when there is none to send (no job token, no usable request
 * token, and nothing this process can sign for). Throws when the call names another workspace than its job or its
 * context, when a token is signed here with no parent to name, and when the token must be derived by the backend
 * and has not been yet (a worker's call for another record than its job's: use scopeTokenForAsync).
 */
export function scopeTokenFor(target: ScopeTarget): string | undefined {
  const plan = planScopeToken(target);
  if (!plan || 'token' in plan) return plan?.token;
  const { from, parent } = plan.derive;
  const cached = cachedDerivedScopeToken(from, parent);
  if (cached) return cached;
  throw new ScopeTokenError(`The call to ${describe(target)} needs a token derived for ${formatParent(parent)}: use scopeTokenForAsync`);
}

/** scopeTokenFor, deriving the token from the running job's when this process cannot sign one for its record. */
export async function scopeTokenForAsync(target: ScopeTarget): Promise<string | undefined> {
  const plan = planScopeToken(target);
  if (!plan || 'token' in plan) return plan?.token;
  return deriveScopeToken(plan.derive.from, plan.derive.parent);
}

function headersOf(target: ScopeTarget, token: string | undefined): Record<string, string> {
  if (!token) {
    throw new ScopeTokenError(`No scope token for the call to ${describe(target)}: no job or request token to send, and this process cannot sign one`);
  }
  return { [SCOPE_TOKEN_HEADER]: token };
}

/** The headers for a call to `target`. Throws when there is no token to send, or it must be derived (scopeHeadersForAsync). */
export function scopeHeadersFor(target: ScopeTarget): Record<string, string> {
  return headersOf(target, scopeTokenFor(target));
}

/** scopeHeadersFor, deriving the token from the running job's when this process cannot sign one for its record. */
export async function scopeHeadersForAsync(target: ScopeTarget): Promise<Record<string, string>> {
  return headersOf(target, await scopeTokenForAsync(target));
}

/**
 * The token the transcription agent sends (`x-scope-token`) with its requests for the call whose room name (Call.externalId) is `callId`
 * in `workspaceId`, for as long as it works on the call: it names the call (`parent`) and does not expire. Throws
 * when this process cannot sign, or when the context is another workspace than the call's.
 */
export function callScopeToken(workspaceId: string, callId: string): string {
  if (!canMintScopeTokens()) throw new ScopeTokenError('This process cannot sign scope tokens');
  const context = currentWorkspaceId();
  if (context && context !== workspaceId) {
    throw new ScopeTokenError(`The call is in workspace ${workspaceId}, the context is ${context}`);
  }
  return mintScopeToken({ wid: workspaceId, sub: 'job:transcription-agent', parent: { kind: 'call', id: callId } });
}
