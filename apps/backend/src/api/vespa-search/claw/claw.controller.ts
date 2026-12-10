import { api } from '@xyne/spec';
import type { z } from 'zod';
import { ContractError, controller, type SealPath } from '@/framework/api';
import { checkSearchFilters } from '@/middleware/validation';
import { AppError } from '@/middleware/errorHandler';
import { cacContextOf } from '@/services/cacConfigService';
import { classifyQueryIntent } from '@/services/queryIntent';
import { searchVespa } from '@/services/vespaSearch';
import { vespaSearchQuerySchema } from '@/validators/vespaSearchValidator';
import { boxHitText } from '../hitText';
import { vespaSchemaFor } from '@/api/vespa-search/vespa-search.controller';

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

/** An AppError (or any refusal the old middlewares passed to next()), answered in errorHandler's shape. */
function appErrorAnswer(error: AppError): ContractError {
  return new ContractError(error.statusCode, { success: false, error: error.message, timestamp: new Date().toISOString() });
}

/** The hit fields that carry stored-encrypted content (message, ticket, canvas, file text) under their own names. */
const hitText = (prefix: readonly string[]): SealPath[] => [
  [...prefix, 'title'],
  [...prefix, 'subtitle'],
  [...prefix, 'context'],
  [...prefix, 'chunks', '[]', 'text'],
];

/** Every place an answer of the search can hold hit text: flat, grouped, apps, a document's chunks, hits within it. */
const SEARCH_SEAL: SealPath[] = [
  ...hitText(['data', 'results', '[]']),
  ...hitText(['data', 'groups', '[]', 'results', '[]']),
  ...hitText(['results', '[]']),
  ['data', 'title'],
  ['data', 'chunks', '[]', 'text'],
  ['data', 'hits', '[]', 'snippet'],
];

/**
 * GET /vespaSearch/claw: the search, with the same checks in the same order as the dashboard's
 * GET /vespaSearch (the Joi query schema, the filter checks, then searchVespa). Through the
 * transit proxy the hit text is sealed and the answer re-encrypted for it.
 */
export const clawSearch = controller(api.vespaSearch.claw.search, { encryptAnswer: { seal: SEARCH_SEAL } }, async ({ query, user, headers }) => {
  const { error, value } = vespaSearchQuerySchema.validate(query, { stripUnknown: true, convert: true });
  if (error) {
    throw appErrorAnswer(new AppError(`Query validation error: ${error.details.map((detail) => detail.message).join(', ')}`, 400));
  }
  const filters = await checkSearchFilters(value);
  if (filters.kind === 'answer') return boxHitText(filters.body) as z.output<typeof api.vespaSearch.claw.search.response>;
  if (filters.kind === 'error') {
    if (filters.error instanceof AppError) throw appErrorAnswer(filters.error);
    throw filters.error;
  }
  const userAgent = headers['user-agent'];
  const { status, body } = await searchVespa({
    query: value,
    user,
    userAgent: (Array.isArray(userAgent) ? userAgent[0] : userAgent) ?? '',
  });
  if (status >= 400) throw new ContractError(status, body);
  // Hit text goes out as the contract marks it (sealed columns opened by the framework).
  return boxHitText(body) as z.output<typeof api.vespaSearch.claw.search.response>;
});

/** GET /vespaSearch/claw/schema?schema=: the raw .sd schema as text/plain (vespaSchemaFor). */
export const clawVespaSchema = controller(api.vespaSearch.claw.schema, async ({ query }, reply) => vespaSchemaFor(query, reply));
