import { route } from '../../../enc-contracts/api-route.js';
import { z } from 'zod';

// ── Users data migration (/migration/users-data-migration/...). User_Migration admins. ──

/** `/migration/users-data-migration`. */
export const usersDataMigration = route('/users-data-migration', {
  /**
   * One-time copy of status emoji, status text, status expiry and last-active time from
   * user_presence into users, in batches. Answers when done; safe to re-run.
   */
  backfillPresenceStatus: {
    method: 'POST',
    path: '/backfill-presence-status',
    body: z.object({ batchSize: z.number().optional(), sleepMs: z.number().optional() }),
    response: z.object({ success: z.literal(true), data: z.record(z.string(), z.unknown()), timestamp: z.string() }),
  },
});
