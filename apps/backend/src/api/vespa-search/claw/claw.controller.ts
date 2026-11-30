import { api } from '@xyne/shared';
import type { z } from 'zod';
import { ContractError, controller } from '@/framework/api';
import { cacContextOf } from '@/services/cacConfigService';
import { classifyQueryIntent } from '@/services/queryIntent';

// ─── cmd+K search for the Claw MCP (/vespaSearch/claw/...) ──────────────────────

/** A bad query, answered as the Joi validator's AppError was (errorHandler's shape). */
const invalidRequest = (issues: z.core.$ZodIssue[]) =>
  new ContractError(400, {
    success: false,
    error: `Query validation error: ${issues.map((i) => i.message).join(', ')}`,
    timestamp: new Date().toISOString(),
  });

/**
 * GET /vespaSearch/claw/intent?q=: whether a cmd+K query is a keyword lookup ('lexical') or
 * needs AI ('ai'); `data` is null when there is no verdict.
 */
export const clawQueryIntent = controller(api.vespaSearch.claw.intent, { invalidRequest }, async ({ query, user, headers }) => {
  if (!user?.id) throw new ContractError(401, { success: false, error: 'Unauthorized' });
  if (!user.workspaceId) throw new ContractError(403, { success: false, error: 'Forbidden: workspace context required' });
  const intent = await classifyQueryIntent(query.q, {
    userId: user.id,
    workspaceId: user.workspaceId,
    cac: cacContextOf(user, headers),
  });
  return { success: true as const, data: intent };
});
