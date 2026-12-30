/**
 * The headers that say which workspace an internal service call is for: one scope token in `x-scope-token`.
 *
 * 1. Inside a job or an internal hop (`runWithJobScope`), the token it carries, in every process: a call for
 *    another workspace than the token's is sent with none.
 * 2. Otherwise a deployment that can sign (the backend's API pods) signs a scope token for the context's workspace;
 *    `target.workspaceId` is used only when there is no context, and a call naming a different workspace than the
 *    context is sent with none. Provisioning (`explicit`), calls for a workspace login (`workspaceAccessId`: another
 *    user's, as a socket push) and calls naming only an org (`orgId`, no workspace) are always signed for what they
 *    name, never forwarded.
 *
 * A user's own access token is never sent as a scope: the few routes that need the user (key setup) attach it
 * themselves. A call with no token to send goes without one (SCOPE-COMPAT, utils/scopeCompat.ts): the service it
 * calls then works as it did before tokens.
 */
import { currentRequest, currentWorkspaceId, getContextOrNull } from '@/database/tenant/context';
import {
  canMintScopeTokens,
  mintScopeToken,
  SCOPE_TOKEN_HEADER,
  scopeTokenWorkspace,
  ScopeTokenError,
} from '@/services/encryption/scopeToken';
import { currentJobQueue, currentJobScopeToken } from '@/services/scopeContext';
import { scopeCompat } from '@/utils/scopeCompat';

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
   * The call is for no workspace and no user, and sends no scope token at all (Google sign-in's code exchange and
   * Google's signing keys, made before anyone is signed in).
   */
  noScope?: boolean;
};

/** The target, for an error message (ids only). */
function describe(target: ScopeTarget): string {
  const parts = [
    target.workspaceId && `workspace ${target.workspaceId}`,
    target.orgId && `org ${target.orgId}`,
    target.workspaceAccessId && `login ${target.workspaceAccessId}`,
    target.explicit && 'explicit',
    target.noScope && 'no scope',
  ].filter(Boolean);
  const queue = currentJobQueue();
  return `${parts.join(', ') || 'no target'}${queue ? ` (in ${queue})` : ''}`;
}

/** Where a call is made from, for the fallback counter: the running job's queue, else a request, else neither. */
function callSite(): string {
  return currentJobQueue() ?? (currentRequest() ? 'request' : 'no job or request');
}

/**
 * The token for a call to `target`, or undefined when there is none to send: a `noScope` call; no job token and
 * nothing this process can sign for; or a call that names another workspace than its job or its context.
 */
export function scopeTokenFor(target: ScopeTarget): string | undefined {
  if (target.noScope) return undefined;
  const canMint = canMintScopeTokens();
  const orgOnly = target.orgId !== undefined && !target.workspaceId;
  const signed = Boolean(target.explicit || orgOnly || target.workspaceAccessId);
  // 1. A forwarded token. Provisioning, org-only and workspace-login calls are signed for what they name where the
  //    key is.
  const forwarded = canMint && signed ? undefined : currentJobScopeToken();
  if (forwarded) {
    const wid = scopeTokenWorkspace(forwarded);
    if (target.workspaceId && wid && wid !== target.workspaceId) {
      // SCOPE-COMPAT: the service works in the workspace the call names, as before tokens.
      scopeCompat('call-other-workspace', callSite(), () => new ScopeTokenError(`The call names workspace ${target.workspaceId}, the forwarded token is for ${wid}`));
      return undefined;
    }
    return forwarded;
  }
  // 2. A scope token, signed here.
  if (!canMint) return undefined;
  const context = target.explicit ? null : currentWorkspaceId();
  if (context && target.workspaceId && context !== target.workspaceId) {
    // SCOPE-COMPAT: the service works in the workspace the call names, as before tokens.
    scopeCompat('call-other-workspace', callSite(), () => new ScopeTokenError(`The call names workspace ${target.workspaceId}, the context is ${context}`));
    return undefined;
  }
  const wid = context ?? target.workspaceId;
  if (!wid) return undefined;
  const userId = getContextOrNull()?.userId;
  const sub = userId ? `user:${userId}` : 'service';
  return mintScopeToken({ wid, oid: target.orgId, sub, ...(target.workspaceAccessId && { wsa: target.workspaceAccessId }) });
}

/** The headers for a call to `target`: none for a `noScope` call, or when there is no token to send. */
export function scopeHeadersFor(target: ScopeTarget): Record<string, string> {
  if (target.noScope) return {};
  const token = scopeTokenFor(target);
  if (!token) {
    // SCOPE-COMPAT: the call goes without a token.
    scopeCompat('call-without-token', callSite(), () => new ScopeTokenError(`No scope token for the call to ${describe(target)}: no job token to send, and this process cannot sign one`));
    return {};
  }
  return { [SCOPE_TOKEN_HEADER]: token };
}

/**
 * The token the transcription agent sends (`x-scope-token`) with its requests for a call in `workspaceId`, for as
 * long as it works on the call. None where this process cannot sign, or when the context is another workspace
 * than the call's.
 */
export function callScopeToken(workspaceId: string): string | undefined {
  const context = currentWorkspaceId();
  const refusal = !canMintScopeTokens()
    ? 'This process cannot sign scope tokens'
    : context && context !== workspaceId
      ? `The call is in workspace ${workspaceId}, the context is ${context}`
      : undefined;
  if (refusal) {
    // SCOPE-COMPAT: the agent works on the call without a token.
    scopeCompat('call-without-token', 'transcription-agent', () => new ScopeTokenError(refusal));
    return undefined;
  }
  return mintScopeToken({ wid: workspaceId, sub: 'job:transcription-agent' });
}
