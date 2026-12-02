import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── Search metrics (/search-metrics/...): dashboard login. Batched client events ───────────
// ─── forwarded to sudo-query. ────────────────────────────────────────────────────────────

/** `/search-metrics`: search analytics events. */
export const searchMetrics = route('/search-metrics', {
  /** The handler checks `events` itself (400 `{ success: false, error }`). */
  record: {
    method: 'POST',
    path: '/metrics',
    body: z.object({ events: z.unknown().optional() }),
    response: z.object({
      success: z.literal(true),
      data: z.object({ processed: z.number(), failed: z.number(), total: z.number() }),
    }),
  },
});
