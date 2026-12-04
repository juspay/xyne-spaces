import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── y-sweet store key backfill (/admin/ysweet-doc-key-backfill). TICKET-MIGRATION admins. ──

/** `/admin/ysweet-doc-key-backfill`: records in Enc the store key of every existing y-sweet doc. */
export const ysweetDocKeyBackfill = route('/ysweet-doc-key-backfill', {
  /** Body `{ dryRun?: true, cursor?, limit?: 200 }`: one page of canvases; pass `nextCursor` back to go on. */
  run: {
    method: 'POST',
    path: '/run',
    body: z.object({ dryRun: z.unknown().optional(), cursor: z.unknown().optional(), limit: z.unknown().optional() }),
    response: z.object({
      success: z.literal(true),
      dryRun: z.boolean(),
      docs: z.number(),
      alreadyRecorded: z.number(),
      fromObject: z.number(),
      newForPlain: z.number(),
      noObject: z.number(),
      failed: z.array(z.object({ docId: z.string(), error: z.string() })),
      nextCursor: z.string().nullable(),
      done: z.boolean(),
    }),
  },
});
