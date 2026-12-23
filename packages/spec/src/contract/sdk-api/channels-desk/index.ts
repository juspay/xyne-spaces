import { route } from '../../../core/api-route.js';
import { unreadableString } from '../../../core/unreadable-string.js';
import { z } from 'zod';
import { dateish } from '../../api/claw-query.js';

/** A desk's ticket on one of the caller's threads: status fields only. Its title is stored encrypted. */
const threadTicket = z.object({
  conversationId: z.string(),
  ticketId: z.string(),
  xyneId: z.string(),
  title: unreadableString(),
  statusV2: z.string(),
  stageName: z.string(),
  priority: z.string(),
  assignee: z.object({ id: z.string(), name: z.string() }).nullable(),
  createdAt: dateish,
  updatedAt: dateish,
});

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
    response: z.object({ tickets: z.array(threadTicket) }),
  },
});
