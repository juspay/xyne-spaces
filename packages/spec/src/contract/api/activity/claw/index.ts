import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { clawPage, commaList, dateish, queryFlag } from '../../claw-query.js';

// ── The caller's activity feed for Claw (/activity/claw), app login ──
// Always the caller's own feed (read ACL and workspace).

/** `/activity/claw`. Key order is the mount order. */
export const claw = route('/claw', {
  /**
   * The caller's activity: filtered by `actions` (actorAction values, comma-separated; a feed
   * tab's set), `classification`, `unreadOnly` and a `from`/`to` window on createdAt (ISO),
   * ordered by createdAt (`order`, default desc).
   */
  list: {
    method: 'GET',
    path: '',
    query: z.object({
      actions: commaList(100, z.string()).optional(),
      classification: z.string().min(1).optional(),
      unreadOnly: queryFlag.optional(),
      from: z.coerce.date().optional(),
      to: z.coerce.date().optional(),
      order: z.enum(['asc', 'desc']).default('desc'),
      ...clawPage(),
    }),
    response: z.object({
      activities: z.array(
        z.object({
          id: z.string(),
          actorAction: z.string(),
          actorId: z.string(),
          classification: z.string(),
          isRead: z.boolean(),
          createdAt: dateish,
          channelId: z.string().nullable(),
          conversationId: z.string().nullable(),
          messageId: z.string().nullable(),
          ticketId: z.string().nullable(),
        }),
      ),
    }),
  },
});
