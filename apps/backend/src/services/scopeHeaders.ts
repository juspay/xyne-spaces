/**
 * The headers that say which workspace an internal service call is for.
 *
 * - Inside a job or an internal hop (`runWithJobScope`), the token it carries, in every process: a call for
 *   another workspace than the token's throws. The backend signs its own only where there is no such token.
 * - Otherwise, a deployment that can sign (the backend) signs a fresh token for the current workspace context;
 *   `target.workspaceId` (what the call site names) is only used when there is no context, and naming a
 *   different workspace than the context is a bug, so it throws.
 * - A job with no token (repeatable and poll jobs) sends its queue's name and the legacy key instead.
 */
import { config } from '@/config/env';
import { currentWorkspaceId, getContextOrNull } from '@/database/tenant/context';
import { canMintScopeTokens, mintScopeToken, SCOPE_TOKEN_HEADER, scopeTokenWorkspace, ScopeTokenError } from '@/services/encryption/scopeToken';
import { currentJobQueue, currentJobScopeToken } from '@/services/scopeContext';

export const LEGACY_JOB_HEADER = 'x-enc-legacy';
export const LEGACY_KEY_HEADER = 'x-enc-legacy-key';

export type ScopeTarget = {
  workspaceId?: string;
  orgId?: string;
  /** The call is for `workspaceId` whatever the context (provisioning a workspace that is being made). */
  explicit?: boolean;
};

/**
 * The scope token for a call to `target`, or undefined when there is none to send (no job token, and nothing
 * this process can sign for). Throws when the call names another workspace than its job or context.
 */
export function scopeTokenFor(target: ScopeTarget): string | undefined {
  const canMint = canMintScopeTokens();
  // Provisioning and org-wide calls are signed for what they name, where the key is.
  const signsItself = canMint && (target.explicit || (target.orgId !== undefined && !target.workspaceId));
  const jobToken = signsItself ? undefined : currentJobScopeToken();
  if (jobToken) {
    const wid = scopeTokenWorkspace(jobToken);
    if (target.workspaceId && wid && wid !== target.workspaceId) {
      throw new ScopeTokenError(`The call names workspace ${target.workspaceId}, the job's token is for ${wid}`);
    }
    return jobToken;
  }
  if (!canMint) return undefined;
  const context = target.explicit ? null : currentWorkspaceId();
  if (context && target.workspaceId && context !== target.workspaceId) {
    throw new ScopeTokenError(`The call names workspace ${target.workspaceId}, the context is ${context}`);
  }
  const wid = context ?? target.workspaceId;
  if (!wid && !target.orgId) return undefined;
  const userId = getContextOrNull()?.userId;
  const sub = userId ? `user:${userId}` : 'service';
  return mintScopeToken({ wid, oid: target.orgId, sub });
}

export function scopeHeadersFor(target: ScopeTarget): Record<string, string> {
  const token = scopeTokenFor(target);
  if (token) return { [SCOPE_TOKEN_HEADER]: token };
  if (canMintScopeTokens()) throw new ScopeTokenError('No workspace or org to scope the call to');
  const legacyKey = config.internal.legacyS2sKey;
  if (!legacyKey) return {};
  return { [LEGACY_JOB_HEADER]: currentJobQueue() ?? 'no-job', [LEGACY_KEY_HEADER]: legacyKey };
}
