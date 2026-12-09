import { route } from '../../../../core/api-route.js';
import { z } from 'zod';

// ── Call routing backfill (/admin/call-routing-backfill). TICKET-MIGRATION admins. ──
// Moves call routing saved on telephony connections before per-desk settings onto the desks, for
// the caller's workspace only. One-off: delete after it has run in prod.

/** One legacy connection: still to move (`pending`), moved, or failed. */
const connection = z.object({ connectionId: z.string(), status: z.enum(['pending', 'moved', 'failed']) });

/** `/admin/call-routing-backfill`. Key order is the mount order. */
export const callRoutingBackfill = route('/call-routing-backfill', {
  /** Read-only: `pending` is the caller's workspace's connections left to move. */
  status: {
    method: 'GET',
    path: '/status',
    response: z.object({
      success: z.literal(true),
      workspaceId: z.string(),
      pending: z.number(),
      connections: z.array(connection),
    }),
  },
  /** Body `{ dryRun?: true }` (default true); the controller checks it itself. Safe to repeat. */
  run: {
    method: 'POST',
    path: '/run',
    body: z.object({ dryRun: z.unknown().optional() }),
    response: z.object({
      success: z.literal(true),
      workspaceId: z.string(),
      dryRun: z.boolean(),
      pending: z.number(),
      moved: z.number(),
      failed: z.number(),
      connections: z.array(connection),
    }),
  },
});
