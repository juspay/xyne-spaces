import { route } from '../../../enc-contracts/api-route.js';
import { derive } from '../../../enc-contracts/extractors.js';
import { unreadableString } from '../../../enc-contracts/unreadable-string.js';
import { z } from 'zod';
import { MessageType } from '../../../zero/types.js';

// ── Conversation replies for the Claw MCP (/conversations/claw), its `user-send-message` tool ──
// The dashboard's own POST /conversations/:conversationId/messages (replyToConversationClient,
// manifest rule rev 3) is a different route and is not changed.

const dateish = z.union([z.date(), z.string()]);

/** Who sent a message, as the reply answers it. */
const sender = z.object({ id: z.string(), name: z.string(), email: z.string(), picture: z.string().optional() });

const attachment = z.object({
  attachmentId: z.string(),
  fileName: z.string(),
  fileSize: z.number(),
  mimeType: z.string(),
  fileUrl: z.string(),
  thumbnailUrl: z.string().nullable().optional(),
  uploadedBy: z.string(),
  messageId: z.string(),
  conversationId: z.string().nullable(),
  createdAt: dateish,
  metadata: z.record(z.string(), z.unknown()).nullable(),
});

/**
 * The answer: the stored reply, or, when the reply was a bot command (`/bot …`), its trigger
 * message with the queued run (`botExecution`). One object, not a union: the backend opens
 * `content` only where an object schema names it.
 */
const replyAnswer = z.object({
  messageId: z.string(),
  conversationId: z.string(),
  content: unreadableString(),
  msgType: z.string(),
  createdAt: dateish,
  sender,
  hasAttachment: z.boolean().optional(),
  edited: z.boolean().optional(),
  attachments: z.array(attachment).optional(),
  botExecution: z.object({ executionId: z.string(), botName: z.string(), queued: z.boolean() }).optional(),
});

/** `/conversations/claw`. Key order is the mount order. */
export const claw = route('/claw', {
  /**
   * A reply in a thread. `content` is encrypted when claw calls as the app through the transit
   * proxy (the encryption service turns it into workspace-DEK ciphertext and extracts the facts
   * below); a user-session call sends it plain and the backend derives the same facts. JSON only:
   * claw sends no files.
   */
  reply: {
    method: 'POST',
    path: '/:conversationId/messages',
    params: z.object({ conversationId: z.string().min(1) }),
    body: z.object({
      content: unreadableString().optional(),
      msgType: z.enum([MessageType.USER, MessageType.BOT]).optional(),
      visibleTo: z.string().nullable().optional(),
      showInChannel: z
        .union([z.boolean(), z.enum(['true', 'false']).transform((value) => value === 'true')])
        .optional(),
    }),
    // What the reply decides on (length, bot command) and what its side effects read (the
    // conversations.send facts: mentions, links, Meet links, command).
    sourceToDerived: {
      content: {
        textLength: derive.textLength,
        isBotCommand: derive.isBotCommand,
        commandName: derive.commandName,
        commandArgs: derive.commandArgs,
        userIds: derive.userIds,
        groupIds: derive.groupIds,
        handles: derive.handles,
        mentionsChannel: derive.mentionsChannel,
        mentionsHere: derive.mentionsHere,
        firstUrl: derive.firstUrl,
        prLinks: derive.prLinks,
        meetLinks: derive.meetLinks,
      },
    },
    response: replyAnswer,
  },
});
