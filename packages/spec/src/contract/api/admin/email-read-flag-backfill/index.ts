import { route } from '../../../../core/api-route.js';
import { z } from 'zod';

// ── email_reads.hasNewEmail backfill (/admin/email-read-flag-backfill). TICKET-MIGRATION admins. ──

/**
 * `/admin/email-read-flag-backfill`: sets email_reads.hasNewEmail for rows still NULL (true where
 * lastReadEmailAt < tickets.lastEmailAt, else false), in the background.
 */
export const emailReadFlagBackfill = route('/email-read-flag-backfill', {
  /**
   * Body `{ batchSize?, delayMs?, dryRun? }` (defaults: 50 rows a batch, 1000 ms between batches).
   * Answers 202 at once with the options it runs with; the backfill goes on in the background.
   */
  run: {
    method: 'POST',
    path: '',
    // Read leniently, as before: a value of the wrong type falls back to its default.
    body: z.object({ batchSize: z.unknown().optional(), delayMs: z.unknown().optional(), dryRun: z.unknown().optional() }),
    response: z.object({
      success: z.literal(true),
      message: z.string(),
      data: z.object({ batchSize: z.number(), delayMs: z.number(), dryRun: z.boolean() }),
      timestamp: z.string(),
    }),
  },
});
