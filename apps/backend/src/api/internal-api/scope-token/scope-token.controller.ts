import { internalApi } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { mintScopeToken, SCOPE_TOKEN_HEADER, verifyScopeToken } from '@/services/encryption/scopeToken';
import { formatParent, parseParent, workspaceOfParent } from '@/services/scopeParent';
import { logger } from '@/utils/logger';

/**
 * POST /internal/scope-token/derive, `x-s2s-key` login: a scope token for a child record, for a worker that queues
 * a job for another record than the one its running job is for (queues/jobScopeHooks.ts). The running job's token
 * (`x-scope-token`) must be a scope token this backend signed, for a workspace; the child must be in that workspace
 * and may be that workspace itself, never an org. The new token keeps the running token's workspace, org and `sub`.
 */
export const deriveScopeToken = controller(internalApi.scopeToken.derive, async ({ body, headers }, reply) => {
  reply.header('Cache-Control', 'no-store');
  const supplied = headers[SCOPE_TOKEN_HEADER];
  const claims = typeof supplied === 'string' && supplied ? verifyScopeToken(supplied) : null;
  if (!claims?.wid) {
    throw new ContractError(403, { error: 'A scope token for a workspace is required' });
  }
  const child = parseParent(body.parent);
  if (!child) {
    throw new ContractError(400, { error: 'parent must be kind:id' });
  }
  // A whole workspace only as the token's own (a worker's Vespa jobs are queued for their workspace); never an org.
  if (child.kind === 'org' || (child.kind === 'workspace' && child.id !== claims.wid)) {
    throw new ContractError(403, { error: "An org, or another workspace than the token's, cannot be derived" });
  }
  const wid = await workspaceOfParent(child);
  if (wid !== claims.wid) {
    logger.warn('[SCOPE] derive refused: the parent is not in the token workspace', { parent: formatParent(child), from: claims.parent });
    throw new ContractError(403, { error: "The parent is not in the token's workspace" });
  }
  return { scopeToken: mintScopeToken({ wid, oid: claims.oid, sub: claims.sub, parent: child }) };
});
