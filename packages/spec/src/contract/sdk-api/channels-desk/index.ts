import { route } from '../../../core/api-route.js';
import { z } from 'zod';

/** `/channels-desk`: a channels desk's tickets, as the SDK reads them. */
export const channelsDesk = route('/channels-desk', {
  /**
   * The desk tickets of the caller's own threads: status fields only, and only for threads the
   * caller can open. Refused (403) when any thread is not theirs.
   */
  tickets: {
    method: 'POST',
    path: '/tickets',
    body: z.object({ conversationIds: z.array(z.string().min(1)).min(1).max(100) }),
    response: z.object({ tickets: z.array(z.record(z.string(), z.unknown())) }),
  },
});
