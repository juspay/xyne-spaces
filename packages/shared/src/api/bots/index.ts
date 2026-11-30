import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

/** `/bots`: the bot catalog. Key order is the mount order. */
export const bots = route('/bots', {
  // The unified bot catalog (dashboard login). Chat and execute stay untyped (streaming).
  list: {
    method: 'GET',
    path: '',
    query: z.object({ scope: z.string().optional(), q: z.string().optional() }),
    response: z.object({
      success: z.literal(true),
      data: z.object({
        bots: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            email: z.string(),
            picture: z.string().optional(),
            description: z.string(),
            scope: z.enum(['conversation', 'thread', 'dm', 'all']).optional(),
            runtimeType: z.enum(['internal', 'external']),
            interactionMode: z.enum(['dm', 'execute']),
            dbUserId: z.string().optional(),
          }),
        ),
        totalCount: z.number(),
      }),
    }),
  },
  get: { method: 'GET', path: '/:botId', params: z.object({ botId: z.string().min(1) }), response: z.object({
      success: z.literal(true),
      data: z.object({
        id: z.string(),
        name: z.string(),
        email: z.string(),
        picture: z.string().optional(),
        description: z.string(),
        scope: z.enum(['conversation', 'thread', 'dm', 'all']).optional(),
        runtimeType: z.enum(['internal', 'external']),
        dbUserId: z.string().optional(),
      }),
    }) },
});
