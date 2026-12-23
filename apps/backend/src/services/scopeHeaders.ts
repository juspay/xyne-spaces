/**
 * The headers that say which workspace an internal service call is for.
 *
 * - A deployment that can sign (the API pods) signs a fresh token for the current workspace context;
 *   `target.workspaceId` (what the call site names) is only used when there is no context, and naming a
 *   different workspace than the context is a bug, so it throws.
 * - A worker sends the token of the job it is running (queued with it). A call for another workspace
 *   than the token's throws.
 * - A job with no token (repeatable and poll jobs) sends its queue's name and the legacy key instead.
 */
import { config } from '@/config/env';
import { currentWorkspaceId, getContextOrNull } from '@/database/tenant/context';
import { canMintScopeTokens, mintScopeToken, SCOPE_TOKEN_HEADER, scopeTokenWorkspace } from '@/services/scopeToken';
import { currentJobQueue, currentJobScopeToken } from '@/services/scopeContext';

export const LEGACY_JOB_HEADER = 'x-enc-legacy';
export const LEGACY_KEY_HEADER = 'x-enc-legacy-key';

export type ScopeTarget = {
  workspaceId?: string;
  orgId?: string;
  /** The call is for `workspaceId` whatever the context (provisioning a workspace that is being made). */
  explicit?: boolean;
};

export class ScopeMismatchError extends Error {}

export function scopeHeadersFor(target: ScopeTarget): Record<string, string> {
  if (canMintScopeTokens()) {
    const context = target.explicit ? null : currentWorkspaceId();
    if (context && target.workspaceId && context !== target.workspaceId) {
      throw new ScopeMismatchError(`The call names workspace ${target.workspaceId}, the context is ${context}`);
    }
    const wid = context ?? target.workspaceId;
    if (!wid && !target.orgId) throw new ScopeMismatchError('No workspace or org to scope the call to');
    const userId = getContextOrNull()?.userId;
    const sub = userId ? `user:${userId}` : 'service';
    return { [SCOPE_TOKEN_HEADER]: mintScopeToken({ wid, oid: target.orgId, sub }) };
  }
  const token = currentJobScopeToken();
  if (token) {
    const wid = scopeTokenWorkspace(token);
    if (target.workspaceId && wid && wid !== target.workspaceId) {
      throw new ScopeMismatchError(`The call names workspace ${target.workspaceId}, the job's token is for ${wid}`);
    }
    return { [SCOPE_TOKEN_HEADER]: token };
  }
  const legacyKey = config.internal.legacyS2sKey;
  if (!legacyKey) return {};
  return { [LEGACY_JOB_HEADER]: currentJobQueue() ?? 'no-job', [LEGACY_KEY_HEADER]: legacyKey };
}
