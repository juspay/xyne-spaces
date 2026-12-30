import { route } from '../../../core/api-route.js';
import { z } from 'zod';

// ── Google Meet processing (/meet): the SAM service's callback ──
// SAM logs in with its Basic key (`sam-service`). The result is posted in the ticket's (or chat's)
// thread by the Xyne Automatic bot.

/** `/meet`. Key order is the mount order. */
export const meet = route('/meet', {
  // DISABLED (go-live fa30d7-10): the body reaches the backend as plain text. Re-enable once its content fields are unreadableString() and the sender encrypts them.
  // /** SAM finished (or failed) processing a Meet: its summary, outcomes, action items and transcript. */
  // callback: {
  //   method: 'POST',
  //   path: '/callback',
  //   query: z.object({
  //     /** `XYNE-123`, or the chat-conversation prefix plus a conversation id. */
  //     xyneTicketId: z.string().optional(),
  //     workspaceId: z.string().optional(),
  //     /** External thread id, for reference. */
  //     threadId: z.string().optional(),
  //     meetCode: z.string().optional(),
  //   }),
  //   body: z.object({
  //     status: z.enum(['completed', 'failed', 'processing']),
  //     result: z
  //       .looseObject({
  //         summary: z.string().optional(),
  //         keyOutcomes: z.array(z.string()).optional(),
  //         actionItems: z.array(z.string()).optional(),
  //         participants: z.array(z.string()).optional(),
  //         duration: z.number().optional(),
  //         transcript: z.string().optional(),
  //       })
  //       .optional(),
  //     error: z.string().optional(),
  //     message: z.string().optional(),
  //   }),
  //   response: z.object({
  //     success: z.literal(true),
  //     message: z.string(),
  //     messageId: z.string(),
  //     conversationId: z.string(),
  //   }),
  // },
});
