import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { searchAnswerSchema } from '../hits.js';

// ── cmd+K search for the Claw MCP (/vespaSearch/claw) ──

/** `/vespaSearch/claw`. Key order is the mount order. */
export const claw = route('/claw', {
  /**
   * The search (searchVespa, shared with the dashboard's GET /vespaSearch and the SDK's GET /search).
   * The query is checked by the backend (the Joi vespaSearchQuerySchema, then the filter checks).
   * The answer has several shapes (flat or grouped hits, a document's chunks, hits within a
   * document, apps, ticket tags), so it is open past `success`. Hits carry stored-encrypted
   * content under their own names (`context`, `title`, `snippet`, chunk `text`): through the
   * transit proxy those are sealed and the answer re-encrypted for it.
   */
  search: {
    method: 'GET',
    path: '',
    query: z.record(z.string(), z.unknown()),
    response: searchAnswerSchema.extend({ success: z.literal(true) }),
  },
  intent: {
    method: 'GET',
    path: '/intent',
    // The messages of the Joi schema it replaces (queryIntentQuerySchema).
    query: z.object({
      q: z
        .string({ error: 'Query parameter "q" is required' })
        .trim()
        .min(1, 'Query parameter "q" cannot be empty')
        .max(500, 'Query cannot exceed 500 characters'),
    }),
    // `data` is null when there is no verdict (feature off, clearly lexical, classifier failed).
    response: z.object({
      success: z.literal(true),
      data: z.object({ mode: z.enum(['lexical', 'ai']), pAI: z.number() }).nullable(),
    }),
  },
  /**
   * The raw Vespa .sd schema definition of `schema` (one of the indexed schemas), as text/plain
   * (vespaSchemaFor, shared with the dashboard's GET /vespaSearch/schema): the agent reads it
   * before building YQL. A config server failure answers its status with a plain-text message.
   */
  schema: {
    method: 'GET',
    path: '/schema',
    query: z.record(z.string(), z.unknown()),
    response: z.never(),
    file: true,
    stream: true,
  },
});
