import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ─── Merchants (/merchants): dashboard login. The tickets Merchant ID filter's search. ─────

const searchParams = z.object({ q: z.unknown().optional(), limit: z.unknown().optional() });
const searchAnswer = z.object({
  success: z.literal(true),
  merchants: z.array(z.object({ mid: z.string() })),
  hasMore: z.boolean(),
});

/** `/merchants`: merchant id search. */
export const merchants = route('/merchants', {
  /** `q` and `limit` are checked by the handler (400 `{ success: false, error, details }`). */
  list: {
    method: 'GET',
    path: '',
    query: searchParams,
    response: searchAnswer,
  },
  /** `list` with its params in the body, so the words never land in a URL. */
  search: {
    method: 'POST',
    path: '/search',
    body: searchParams,
    response: searchAnswer,
  },
});
