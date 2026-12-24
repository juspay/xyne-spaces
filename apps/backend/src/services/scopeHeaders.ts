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
 *    is no context, and naming a different workspace than the context throws.
 *
 * A job with no token (repeatable and poll jobs) sends its queue's name instead; the caller's own service key
 * goes with it as on every internal call.
 */
import { currentRequest, currentWorkspaceId, getContextOrNull } from '@/database/tenant/context';
import { canMintScopeTokens, isAccessToken, mintScopeToken, SCOPE_TOKEN_HEADER, scopeTokenWorkspace, ScopeTokenError } from '@/services/encryption/scopeToken';
import { currentJobQueue, currentJobScopeToken } from '@/services/scopeContext';

export const JOB_NAME_HEADER = 'x-enc-job';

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
};

/**
 * The token for a call to `target`, or undefined when there is none to send (no job token, no request user,
 * and nothing this process can sign for). Throws when the call names another workspace than its job, its
 * request's token or its context.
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
  const userId = getContextOrNull()?.userId;
  const sub = userId ? `user:${userId}` : 'service';
  return mintScopeToken({ wid, oid: target.orgId, sub, ...(target.workspaceAccessId && { wsa: target.workspaceAccessId }) });
}

export function scopeHeadersFor(target: ScopeTarget): Record<string, string> {
  const token = scopeTokenFor(target);
  if (token) return { [SCOPE_TOKEN_HEADER]: token };
  if (canMintScopeTokens()) throw new ScopeTokenError('No workspace or org to scope the call to');
  return { [JOB_NAME_HEADER]: currentJobQueue() ?? 'no-job' };
}

/**
 * The token work queued now for `sub` (`job:<queue>`) should carry, if any. Queued work never carries a user's
 * access token (it would sit in Redis for as long as the job waits): when the running token is one (adopted
 * from an internal hop), a scope token is signed for its workspace where this process can sign, and the work
 * is otherwise tokenless.
 */
export function queuedScopeToken(sub: string, { delay = 0, ids, now = Date.now() }: { delay?: number; ids?: string[]; now?: number } = {}): string | undefined {
  const running = currentJobScopeToken();
  const runningIsAccess = running !== undefined && isAccessToken(running);
  if (running && !runningIsAccess && delay === 0) return running;
  if (canMintScopeTokens()) {
    const wid = currentWorkspaceId() ?? (runningIsAccess ? scopeTokenWorkspace(running) : undefined);
    if (!wid) return undefined;
    return mintScopeToken({ wid, sub, ids, runAt: now + delay }, now);
  }
  return undefined;
}

/**
 * The token the transcription agent sends (`x-scope-token`) with its requests for call `callId` in `workspaceId`.
 * Valid for fifteen minutes; the agent asks for a fresh one with the call's agent session. Throws when this
 * process cannot sign, or when the context is another workspace than the call's.
 */
export function callScopeToken(workspaceId: string, callId: string): string {
  if (!canMintScopeTokens()) throw new ScopeTokenError('This process cannot sign scope tokens');
  const context = currentWorkspaceId();
  if (context && context !== workspaceId) {
    throw new ScopeTokenError(`The call is in workspace ${workspaceId}, the context is ${context}`);
  }
  return mintScopeToken({ wid: workspaceId, sub: 'job:transcription-agent', job: { kind: 'call', id: callId } });
}
