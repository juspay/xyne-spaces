import { route } from '../../../../core/api-route.js';
import { z } from 'zod';

// ── Ticket title backfill (/admin/ticket-title-backfill). TICKET-MIGRATION admins. ──
// One-off, for the caller's workspace: seals the tickets' titles still stored as plain text (with DB
// encryption on), fills Ticket.titleHash where it is missing, and removes the title text old activity
// values still carry. Idempotent and resumable: a run picks up only what is still left. Delete after
// it has run in prod.

/**
 * What is left to do in the caller's workspace. `toSeal` is null when DB encryption is off (nothing to
 * seal). `toHash` also counts tickets with a blank title, which have no hash.
 */
const remaining = z.object({
  toSeal: z.number().nullable(),
  toHash: z.number(),
  activitiesToScrub: z.number(),
});

/** `/admin/ticket-title-backfill`. Key order is the mount order. */
export const ticketTitleBackfill = route('/ticket-title-backfill', {
  /** Read-only: the counts still left. */
  status: {
    method: 'GET',
    path: '/status',
    response: z.object({ success: z.literal(true), workspaceId: z.string(), remaining }),
  },
  /**
   * Body `{ dryRun?, batchSize?, maxBatches? }` (dry run by default: counts only). Each phase runs up
   * to `maxBatches` batches of `batchSize` rows; run it again until `remaining` is all zero.
   */
  run: {
    method: 'POST',
    path: '/run',
    body: z.object({
      dryRun: z.boolean().default(true),
      batchSize: z.number().int().min(1).max(1000).default(200),
      maxBatches: z.number().int().min(1).max(1000).default(50),
    }),
    response: z.object({
      success: z.literal(true),
      workspaceId: z.string(),
      dryRun: z.boolean(),
      sealed: z.number(),
      hashed: z.number(),
      activitiesScrubbed: z.number(),
      failed: z.number(),
      remaining,
    }),
  },
});
