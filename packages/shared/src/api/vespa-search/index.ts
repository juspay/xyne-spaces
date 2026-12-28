import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';
import { claw } from './claw/index.js';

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
  /** Search across the indexed documents; a filter that can match nothing answers empty results. */
  search: {
    method: 'GET',
    path: '',
    query: anyQuery,
    // Always a JSON object, of several shapes; passed through whole.
    response: z.record(z.string(), z.unknown()),
  },
  /** `search` with its parameters in the body, so the words never land in a URL. The dashboard uses this one. */
  searchByBody: {
    method: 'POST',
    path: '',
    body: anyQuery,
    response: z.record(z.string(), z.unknown()),
  },
  /** Whether `q` is a keyword lookup or a question for AI; `data` is null when there is no verdict. */
  intent: {
    method: 'GET',
    path: '/intent',
    query: anyQuery,
    response: z.object({ success: z.literal(true), data: z.unknown() }),
  },
  /** `intent` with `q` in the body. */
  intentByBody: {
    method: 'POST',
    path: '/intent',
    body: anyQuery,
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
