import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── Form entity value backfill (/admin/form-entity-value-backfill). TICKET-MIGRATION admins. ──

/** `/admin/form-entity-value-backfill`: copies old custom-field values into the typed columns. Key order is the mount order. */
export const formEntityValueBackfill = route('/form-entity-value-backfill', {
  /** `pending`: custom-field values still stored only in actualFieldValue. */
  status: {
    method: 'GET',
    path: '/status',
    response: z.object({ success: z.boolean(), pending: z.number() }),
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
      success: z.boolean(),
      dryRun: z.boolean(),
      done: z.boolean(),
      remaining: z.number(),
      nextCursor: z.string().nullable(),
      totals: z.object({
        scanned: z.number(),
        written: z.number(),
        emptyValues: z.number(),
        unknownField: z.number(),
        unconvertible: z.number(),
      }),
      batches: z.array(z.object({ batch: z.number(), scanned: z.number(), written: z.number() })),
      unconvertibleFields: z.array(
        z.object({
          fieldId: z.string(),
          fieldName: z.string(),
          fieldType: z.string(),
          count: z.number(),
          /** The first unconvertible stored value seen, as stored (any JSON). */
          sample: z.unknown(),
        }),
      ),
    }),
  },
});
