import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

// ─── Unified bots (/bots/...): dashboard login. ──────────────────────────────────────────
// Triggering a bot run in a conversation. Listing, lookup and the streaming chat are not here.
// Refusals are `{ success: false, error }`.

/** `/bots`: unified bot runs. */
export const bots = route('/bots', {
  /** Trigger `botId` in a conversation: a trigger message is posted and the run queued (or streamed). */
  execute: {
    method: 'POST',
    path: '/:botId/execute',
    params: z.object({ botId: z.string() }),
    // The handler answers its own 400 when channelId or conversationId is missing.
    body: z
      .object({
        channelId: z.unknown().optional(),
        conversationId: z.unknown().optional(),
        parameters: z.unknown().optional(),
      })
      .optional(),
    response: z.object({
      success: z.literal(true),
      data: z.object({
        executionId: z.string(),
        botId: z.string(),
        // Echoed from the request as sent.
        channelId: z.unknown(),
        conversationId: z.string(),
        status: z.enum(['streaming', 'queued']),
      }),
    }),
  },
});
