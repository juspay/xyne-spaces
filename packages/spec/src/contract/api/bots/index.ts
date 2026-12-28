import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../../core/unreadable-string.js';
import { derive } from '../../../core/extractors.js';

/** `/bots`: the bot catalog. Key order is the mount order. */
export const bots = route('/bots', {
  // The unified bot catalog, a chat with a bot, and triggering one (dashboard login).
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
  /**
   * Chat with `botId` in the caller's DM with it: the message is posted in a new conversation and
   * the bot's answer streamed as Server-Sent Events (`data: <json>` frames: `message_created`,
   * the bot's events, then `data: [DONE]`). A request without a `message` (or an empty one) is a
   * 400 `{ success: false, error: 'Message is required' }`.
   */
  chat: {
    method: 'POST',
    path: '/:botId/chat',
    params: z.object({ botId: z.string() }),
    // Sealed: the backend never reads it. It decides on the facts (blank is the same 400).
    body: z.object({ message: unreadableString(z.string().min(1)) }),
    sourceToDerived: { message: { textIsEmpty: derive.textIsEmpty, textLength: derive.textLength } },
    response: z.never(),
    stream: true,
  },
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
        // Only the message, sealed: the backend never reads it. Other keys are dropped.
        parameters: z.object({ message: unreadableString().optional() }).optional(),
      })
      .optional(),
    sourceToDerived: { 'parameters.message': { textIsEmpty: derive.textIsEmpty, textLength: derive.textLength } },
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
