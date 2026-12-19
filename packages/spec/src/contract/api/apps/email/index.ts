import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { email as deskEmail } from '../../email/index.js';

// ─── Xyne Apps email (/apps/email/...), bot token ─────────────────────────────
// A desk conversation's emails, and the reply. An email's subject and body are sealed (answered as
// `unreadableString()`, converted to the caller's key); addresses are plain; a stored attachment's
// file name is sealed. Query rules are the controller's own
// (apps EmailController), moved here; the reply is the dashboard's (api.email.reply).

const timestamp = z.union([z.date(), z.string()]);

/** `/apps/email`: desk email for bots. Key order is the mount order. */
export const email = route('/email', {
  /** The emails of a conversation, oldest first, a page at a time (`cursor`, `limit` up to 1000). */
  emailReplies: {
    method: 'GET',
    path: '/emailReplies',
    query: z.object({
      channelId: z.string().min(1, 'Channel ID is required').trim().optional(),
      channelName: z.string().min(1, 'Channel name is required').trim().optional(),
      conversationId: z.string().min(1, 'Conversation ID is required').trim(),
      limit: z
        .string()
        .optional()
        .transform((val) => (val ? parseInt(val, 10) : 1000)),
      cursor: z.string().optional(),
    }),
    response: z.object({
      items: z.array(
        z.object({
          id: z.string(),
          /** The thread's root email (itself for a root). */
          parentId: z.string(),
          type: z.string(),
          subject: unreadableString(),
          content: unreadableString(),
          to: z.array(z.string()),
          from: z.string(),
          cc: z.array(z.string()),
          bcc: z.array(z.string()),
          createdAt: timestamp,
        }),
      ),
      nextCursor: z.string().optional(),
      hasMore: z.boolean(),
    }),
  },
  /** Sends a reply (REPLY or REPLY_ALL) as the bot: the dashboard's reply (api.email.reply), its body checked by the controller. */
  reply: {
    method: 'POST',
    path: '/:conversationId/reply',
    params: deskEmail.reply.params,
    body: deskEmail.reply.body,
    response: z.object({
      success: z.literal(true),
      emailId: z.string(),
      threadId: z.string(),
      attachments: z.array(
        z.object({ id: z.string(), url: z.string(), originalFilename: unreadableString(), size: z.number(), mimetype: z.string() }),
      ),
    }),
  },
});
