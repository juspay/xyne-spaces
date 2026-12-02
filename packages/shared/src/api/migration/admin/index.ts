import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── Migration admin tools (/migration/admin/...). TICKETS admins. ──

/** The reconstruction run's input: one channel, a dry run unless `dryRun: false`, optionally some tickets. */
const reconstructStagesBody = z
  .object({
    channelId: z.string().trim().min(1, 'channelId is required'),
    dryRun: z.boolean().optional(),
    ticketIds: z.array(z.string().trim().min(1, 'ticketIds must contain non-empty strings')).optional(),
  })
  .strict();

/** `/migration/admin`. Key order is the mount order. */
export const admin = route('/admin', {
  /**
   * Rebuilds the stage and status of a channel's migrated tickets from their history. Answers
   * server-sent events: `start`, one `batch` per ten tickets, `complete`, then `end` (`ping`
   * every 20 s, `error` if the run fails).
   */
  reconstructStages: {
    method: 'POST',
    path: '/reconstruct-stages',
    body: reconstructStagesBody,
    response: z.never(),
    stream: true,
  },
});
