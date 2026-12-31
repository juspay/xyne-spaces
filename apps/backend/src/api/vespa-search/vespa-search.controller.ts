import type { IncomingHttpHeaders } from 'node:http';
import { api } from '@xyne/spec';
import type Joi from 'joi';
import type { z } from 'zod';
import { ContractError, controller, file, stream, type Reply } from '@/framework/api';
import { AppError } from '@/middleware/errorHandler';
import { checkSearchFilters } from '@/middleware/validation';
import { searchVespa } from '@/services/vespaSearch';
import type { AuthenticatedUser } from '@/types/express';
import { queryIntentFor } from '@/services/queryIntent/handler';
import { fetchVespaSchema } from '@/services/vespaSearch/schemaHandler';
import { queryIntentQuerySchema, vespaSchemaQuerySchema, vespaSearchQuerySchema } from '@/validators/vespaSearchValidator';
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

/** The search behind GET and POST /vespaSearch: a filter that can match nothing answers empty results, as before. */
async function search(params: Record<string, unknown>, user: AuthenticatedUser | undefined, userAgent: string | undefined) {
  const checked = checkQuery(vespaSearchQuerySchema, params);
  const filters = await checkSearchFilters(checked);
  if (filters.kind === 'answer') return boxHitText(filters.body) as z.output<typeof api.vespaSearch.search.response>;
  if (filters.kind === 'error') {
    if (filters.error instanceof AppError) throw appError(filters.error.statusCode, filters.error.message);
    throw filters.error;
  }
  const { status, body } = await searchVespa({ query: checked, user, userAgent: userAgent ?? '' });
  // Every answer of the search core is a JSON object (its shapes vary); hit text goes out as the contract marks it.
  return boxHitText(answered(status, body)) as z.output<typeof api.vespaSearch.search.response>;
}

export const vespaSearch = controller(api.vespaSearch.search, ({ query, user, userAgent }) => search(query, user, userAgent));

export const vespaSearchByBody = controller(api.vespaSearch.searchByBody, ({ body, user, userAgent }) => search(body, user, userAgent));

/** The classification behind GET and POST /vespaSearch/intent. */
async function intent(params: Record<string, unknown>, user: AuthenticatedUser | undefined, headers: Readonly<IncomingHttpHeaders>) {
  const checked = checkQuery(queryIntentQuerySchema, params);
  const { status, body } = await queryIntentFor(checked.q as string, user, headers);
  return answered(status, body) as { success: true; data: unknown };
}

export const vespaSearchIntent = controller(api.vespaSearch.intent, ({ query, user, headers }) => intent(query, user, headers));

export const vespaSearchIntentByBody = controller(api.vespaSearch.intentByBody, ({ body, user, headers }) => intent(body, user, headers));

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
