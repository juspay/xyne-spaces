import { route } from '../../../core/api-route.js';
import { derive } from '../../../core/extractors.js';
import { unreadableString } from '../../../core/unreadable-string.js';
import { z } from 'zod';
import { brainFileLink, claw } from './claw/index.js';
import { searchAnswerSchema } from './hits.js';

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
   * Where a source (`sourceId`, s_ + 12 hex) or a wiki page (`page`, its slug) of the caller's own
   * Brain sits in the Knowledge Base: the KB viewer's footnote and [[slug]] links (review R-5).
   * Only the caller's Brain is searched; anything else is 404. The slug can name a person or a deal: it is sealed, and
   * the backend gets it hashed under a key only the transformer has.
   */
  brainLink: {
    method: 'POST',
    path: '/brain/link',
    body: z.object({
      sourceId: z.string().regex(/^s_[0-9a-f]{12}$/).optional(),
      page: unreadableString().optional(),
    }),
    sourceToDerived: { page: { brainRefs: derive.brainRefs } },
    response: z.object({ success: z.literal(true), link: brainFileLink }),
  },
  /** Search across the indexed documents; a filter that can match nothing answers empty results. */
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
