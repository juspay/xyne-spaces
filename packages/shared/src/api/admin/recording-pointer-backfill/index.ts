import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── Recording summary pointer backfill (/admin/recording-pointer-backfill). TICKET-MIGRATION admins. ──

/** `/admin/recording-pointer-backfill`: links orphaned detailed-summary canvases onto their call. Key order is the mount order. */
export const recordingPointerBackfill = route('/recording-pointer-backfill', {
  /** Read-only counts: `linkable` is the real work outstanding. */
  status: {
    method: 'GET',
    path: '/status',
    response: z.object({
      success: z.literal(true),
      linkable: z.number(),
      pointerAbsent: z.number(),
      summaryCanvases: z.number(),
    }),
  },
  /**
   * Runs batches; the controller reads each option leniently (a bad value falls back to its
   * default), so the fields are open here.
   */
  run: {
    method: 'POST',
    path: '/run',
    body: z.object({
      batchSize: z.unknown().optional(),
      delayMs: z.unknown().optional(),
      maxBatches: z.unknown().optional(),
      dryRun: z.unknown().optional(),
      cursor: z.unknown().optional(),
    }),
    response: z.object({
      success: z.literal(true),
      dryRun: z.boolean(),
      totalUpdated: z.number(),
      batches: z.array(z.object({ batch: z.number(), updated: z.number(), remaining: z.number() })),
      done: z.boolean(),
      nextCursor: z.string().nullable(),
      linkedExternalIds: z.array(z.string()),
    }),
  },
});
