import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

/** `/user-activity`: the caller's activity feed. Key order is the mount order. */
export const userActivity = route('/user-activity', {
  // The caller's own activity feed (dashboard login), aliases applied.
  list: {
    method: 'GET',
    path: '',
    query: z.object({ cursor: z.string().optional(), limit: z.string().optional() }),
    response: z.object({
      data: z.array(
        z.object({
          id: z.string(),
          userId: z.string(),
          sessionId: z.string(),
          eventName: z.string(),
          eventCategory: z.string(),
          originalEventName: z.string(),
          originalEventCategory: z.string(),
          eventLabel: z.string().nullable(),
          url: z.string(),
          triggerType: z.string(),
          contextMetadata: z.record(z.string(), z.unknown()).nullable(),
          platform: z.enum(['WEB', 'ELECTRON', 'MOBILE']),
          relatedData: z.unknown(),
          timestamp: z.string(),
          hasAlias: z.boolean(),
          isBlacklisted: z.boolean(),
        }),
      ),
      pagination: z.object({ hasMore: z.boolean(), nextCursor: z.string().nullable() }),
    }),
  },
});
