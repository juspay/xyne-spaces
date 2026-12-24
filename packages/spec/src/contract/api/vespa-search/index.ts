import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { claw } from './claw/index.js';
import { searchAnswerSchema } from './hits.js';
import { searchWords } from './words.js';

// ─── Vespa search (/vespaSearch): dashboard login. ────────────────────────────────────────
// Cmd+K and the pickers' search, and the query-intent classifier. The query is checked by the
// controllers with the backend's Joi schemas (vespaSearchValidator), as before: the contracts
// take any query, so a bad one keeps its old answer, 400 `{ success: false, error: 'Query
// validation error: ...', timestamp }`. The search answers several shapes (grouped or flat
// hits, chunks, tags, ids, apps), so its answer stays open. `/vespaSearch/schema` answers
// plain text. Claw's routes are `claw` (/vespaSearch/claw/...).

const anyQuery = z.record(z.string(), z.unknown());

/** `/vespaSearch`. Key order is the mount order. */
export const vespaSearch = route('/vespaSearch', {
  /** Claw's tools (`/claw/...`), before anything a `:param` path could capture. */
  claw,
  /**
   * Search across the indexed documents; a filter that can match nothing answers empty results. The dashboard encrypts
   * the searched text, and only the Vespa gateway opens it: `queryInfo` is what the backend needs to know about it.
   */
  searchText: {
    method: 'POST',
    path: '',
    body: z.object({
      /** The text (at most 500 characters typed, up to twice that with its symbols escaped); absent when there is none. */
      q: searchWords(1000).optional(),
      /** prepareSearchText (@xyne/shared) works it out from the typed text; absent for ids and tags. */
      queryInfo: z
        .object({
          exactMatch: z.boolean(),
          wordCount: z.number().int().min(0).max(500),
          semantic: z.boolean(),
        })
        .optional(),
      /** The filters and options, as the GET's query has them. */
      filters: anyQuery,
    }),
    sourceToDerived: { q: {} },
    response: searchAnswerSchema,
  },
  /** The same search with its text in the query, readable: for dashboards opened before the POST, and the desktop app's agent search. */
  search: {
    method: 'GET',
    path: '',
    query: anyQuery,
    // Always a JSON object, of several shapes; passed through whole, with the hits' sealed text marked.
    response: searchAnswerSchema,
  },
  /** Whether `q` is a keyword lookup or a question for AI; `data` is null when there is no verdict. */
  intent: {
    method: 'GET',
    path: '/intent',
    query: anyQuery,
    response: z.object({ success: z.literal(true), data: z.unknown() }),
  },
  /**
   * The raw Vespa .sd schema definition of `schema` (one of the indexed schemas), as text/plain:
   * the AI agent reads it before building YQL. A config server failure answers its status (503
   * when unreachable) with a plain-text message.
   */
  schema: {
    method: 'GET',
    path: '/schema',
    query: anyQuery,
    response: z.never(),
    file: true,
    stream: true,
  },
});
