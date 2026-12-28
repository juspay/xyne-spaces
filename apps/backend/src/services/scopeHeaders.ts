/**
 * The headers that say which workspace an internal service call is for: one token in `x-scope-token`.
 *
 * 1. Inside a job or an internal hop (`runWithJobScope`), the token it carries, in every process: a call for
 *    another workspace than the token's throws.
 * 2. In a user's request, that user's own access token (`req.authToken`), when the call is for the request's
 *    workspace and names no other login: nothing is signed. Naming another workspace than the token's throws.
 * 3. Otherwise a deployment that can sign (the backend) signs a scope token: provisioning (`explicit`),
 *    org-wide calls, calls for a workspace login (`workspaceAccessId`: another user's, as a socket push), and
 *    calls with no user request. The workspace is the context's; `target.workspaceId` is used only when there
 *    is no context, and naming a different workspace than the context throws. Every signed token names the
 *    record the call is for (`parent`): `target.parent`, else the running job's, else the workspace being
 *    provisioned (`explicit`) or the org (org-wide calls). A call with none of these throws: pass `parent`.
 *
 * A call with no token to send throws: a job of a tokenless queue can make no internal calls.
 */
import { currentRequest, currentWorkspaceId, getContextOrNull } from '@/database/tenant/context';
import { canMintScopeTokens, mintScopeToken, SCOPE_TOKEN_HEADER, scopeTokenWorkspace, ScopeTokenError } from '@/services/encryption/scopeToken';
import { currentJobParent, currentJobQueue, currentJobScopeToken } from '@/services/scopeContext';
import type { Parent } from '@/services/scopeParent';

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
};

/** The target, for an error message (ids only). */
function describe(target: ScopeTarget): string {
  const parts = [
    target.workspaceId && `workspace ${target.workspaceId}`,
    target.orgId && `org ${target.orgId}`,
    target.workspaceAccessId && `login ${target.workspaceAccessId}`,
    target.explicit && 'explicit',
  ].filter(Boolean);
  const queue = currentJobQueue();
  return `${parts.join(', ') || 'no target'}${queue ? ` (in ${queue})` : ''}`;
}

/**
 * The token for a call to `target`, or undefined when there is none to send (no job token, no request user,
 * and nothing this process can sign for). Throws when the call names another workspace than its job, its
 * request's token or its context, and when a token is signed here with no parent to name.
 */
export function scopeTokenFor(target: ScopeTarget): string | undefined {
  const canMint = canMintScopeTokens();
  const orgOnly = target.orgId !== undefined && !target.workspaceId;
  const signed = Boolean(target.explicit || orgOnly || target.workspaceAccessId);
  // 1. A forwarded token, of either kind. Provisioning, org-wide and workspace-login calls are signed for
  //    what they name where the key is.
  const forwarded = canMint && signed ? undefined : currentJobScopeToken();
  if (forwarded) {
    const wid = scopeTokenWorkspace(forwarded);
    if (target.workspaceId && wid && wid !== target.workspaceId) {
      throw new ScopeTokenError(`The call names workspace ${target.workspaceId}, the forwarded token is for ${wid}`);
    }
    return forwarded;
  }
  // 2. The request's own user token.
  const userToken = signed ? undefined : currentRequest()?.authToken;
  if (userToken) {
    const tokenWorkspace = scopeTokenWorkspace(userToken);
    if (target.workspaceId && tokenWorkspace && target.workspaceId !== tokenWorkspace) {
      throw new ScopeTokenError(`The call names workspace ${target.workspaceId}, the request's token is for ${tokenWorkspace}`);
    }
    const context = currentWorkspaceId();
    // A scope opened for another workspace inside the request is signed for below.
    if (!context || context === tokenWorkspace) return userToken;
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
  return mintScopeToken({ wid, oid: target.orgId, sub, parent, ...(target.workspaceAccessId && { wsa: target.workspaceAccessId }) });
}

/** The headers for a call to `target`. Throws when there is no token to send. */
export function scopeHeadersFor(target: ScopeTarget): Record<string, string> {
  const token = scopeTokenFor(target);
  if (!token) throw new ScopeTokenError(`No scope token for the call to ${describe(target)}`);
  return { [SCOPE_TOKEN_HEADER]: token };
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
