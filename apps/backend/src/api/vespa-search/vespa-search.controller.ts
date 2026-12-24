import { api } from '@xyne/spec';
import type Joi from 'joi';
import type { z } from 'zod';
import { ContractError, controller, file, stream, type Reply } from '@/framework/api';
import { AppError } from '@/middleware/errorHandler';
import { checkSearchFilters } from '@/middleware/validation';
import { searchVespa } from '@/services/vespaSearch';
import { queryIntentFor } from '@/services/queryIntent/handler';
import { fetchVespaSchema } from '@/services/vespaSearch/schemaHandler';
import { queryIntentQuerySchema, vespaSchemaQuerySchema, vespaSearchQuerySchema } from '@/validators/vespaSearchValidator';
import { textForIndex } from '@/vespa/indexText';
import type { SearchTextInfo } from '@xyne/shared';
import { boxHitText } from './hitText';

/**
 * Vespa search (/vespaSearch) on the typed framework: same checks, order and answers as the
 * Express chain it replaces (validateQuery → validateSearchFilters → searchHandler, and
 * validateQuery → queryIntentHandler). The /vespaSearch/claw copies stay Express routes and
 * share searchVespa / checkSearchFilters / queryIntentFor.
 */

/** The 400/500 the Express error handler answered for an AppError. */
const appError = (status: number, error: string): ContractError =>
  new ContractError(status, { success: false, error, timestamp: new Date().toISOString() });

/** The query checked and converted as validateQuery did (Joi, unknown keys dropped). */
function checkQuery(schema: Joi.ObjectSchema, query: Record<string, unknown>): Record<string, unknown> {
  const { error, value } = schema.validate(query, { stripUnknown: true, convert: true });
  if (error) {
    throw appError(400, `Query validation error: ${error.details.map((detail) => detail.message).join(', ')}`);
  }
  return value as Record<string, unknown>;
}

/** A 2xx answer's body, or its refusal thrown. */
function answered(status: number, body: unknown): unknown {
  if (status >= 400) throw new ContractError(status, body as { error: string });
  return body;
}

/** A checked search's answer: a filter that can match nothing answers empty results, as before. */
async function searchAnswer(
  checked: Record<string, unknown>,
  user: Parameters<typeof searchVespa>[0]['user'],
  userAgent: string | undefined,
  queryInfo?: SearchTextInfo,
): Promise<z.output<typeof api.vespaSearch.search.response>> {
  const filters = await checkSearchFilters(checked);
  if (filters.kind === 'answer') return boxHitText(filters.body) as z.output<typeof api.vespaSearch.search.response>;
  if (filters.kind === 'error') {
    if (filters.error instanceof AppError) throw appError(filters.error.statusCode, filters.error.message);
    throw filters.error;
  }
  const { status, body } = await searchVespa({ query: checked, user, userAgent: userAgent ?? '', queryInfo });
  // Every answer of the search core is a JSON object (its shapes vary); hit text goes out as the contract marks it.
  return boxHitText(answered(status, body)) as z.output<typeof api.vespaSearch.search.response>;
}

/** POST /vespaSearch: the searched text is passed on as it came, encrypted, for the Vespa gateway to open. */
export const vespaSearchText = controller(api.vespaSearch.searchText, async ({ body, user, userAgent }) => {
  const checked = checkQuery(vespaSearchQuerySchema, { ...body.filters, q: '' });
  return searchAnswer({ ...checked, q: textForIndex(body.q) ?? '' }, user, userAgent, body.queryInfo);
});

/** GET /vespaSearch: the same search with a readable text, for dashboards opened before the POST. */
export const vespaSearch = controller(api.vespaSearch.search, async ({ query, user, userAgent }) =>
  searchAnswer(checkQuery(vespaSearchQuerySchema, query), user, userAgent));

/** GET /vespaSearch/intent?q= */
export const vespaSearchIntent = controller(api.vespaSearch.intent, async ({ query, user, headers }) => {
  const checked = checkQuery(queryIntentQuerySchema, query);
  const { status, body } = await queryIntentFor(checked.q as string, user, headers);
  return answered(status, body) as { success: true; data: unknown };
});

/**
 * GET /vespaSearch/schema?schema= (and Claw's /vespaSearch/claw/schema): the raw .sd schema as
 * text/plain. A config server failure keeps its plain-text answer with its status (written on the
 * response, as a refusal is JSON).
 */
export async function vespaSchemaFor(query: Record<string, unknown>, reply: Reply) {
  const checked = checkQuery(vespaSchemaQuerySchema, query);
  const result = await fetchVespaSchema(checked.schema as string);
  if (!result.ok) {
    return stream(async (res) => {
      res.status(result.status).send(result.text);
    });
  }
  reply.header('Content-Type', 'text/plain; charset=utf-8');
  return file(Buffer.from(result.text));
}

export const vespaSchema = controller(api.vespaSearch.schema, async ({ query }, reply) => vespaSchemaFor(query, reply));
