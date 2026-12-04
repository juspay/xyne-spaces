import { route } from '../../enc-contracts/api-route.js';
import { derive } from '../../enc-contracts/extractors.js';
import { unreadableString } from '../../enc-contracts/unreadable-string.js';
import { z } from 'zod';
import { MessageType } from '../../zero/types.js';
import { claw, replyAnswer } from './claw/index.js';

// ─── Conversations (/conversations/...): dashboard login. ───────────────────────────────
// The caller's thread list, recently visited conversations, a conversation or message looked
// up for mobile prefetch, Twin reply drafts, a conversation's agent progress and cancel, and a
// reply in a thread (multipart, with files).

const conversationId = z.object({ conversationId: z.string() });
const draftId = z.object({ draftId: z.string() });

/** `/conversations`. Key order is the mount order (literal paths before `/:conversationId/...`). */
export const conversations = route('/conversations', {
  /** Claw's tools (`/claw/...`), before anything a `:param` path could capture. */
  claw,
  /** A page of the caller's threads: `limit` 1-50 (default 10), `cursor`, `sort` `sections` (default) or `recent`. */
  threads: {
    method: 'GET',
    path: '/threads',
    query: z.object({
      limit: z.coerce.number().int().min(1).max(50).default(10),
      cursor: z.string().min(1).max(2048).optional(),
      sort: z.enum(['sections', 'recent']).default('sections'),
    }),
    response: z.object({
      threads: z.array(z.unknown()),
      nextCursor: z.string().nullable(),
      hasMore: z.boolean(),
    }),
  },
  /** Sends the Twin reply draft (optionally edited). The handler reads `editedMessage` only when it is a string. */
  approveReplyDraft: {
    method: 'POST',
    path: '/reply-drafts/:draftId/approve',
    params: draftId,
    body: z.object({ editedMessage: z.unknown().optional() }),
    response: z.object({
      success: z.literal(true),
      posted: z.object({ channelId: z.string(), conversationId: z.string().optional() }).optional(),
    }),
  },
  /** Drops the Twin reply draft: 200, or 204 (no body) when it is already gone. */
  declineReplyDraft: {
    method: 'POST',
    path: '/reply-drafts/:draftId/decline',
    params: draftId,
    response: z.object({ success: z.literal(true) }),
  },
  /** Latest conversations and full threads of every channel the caller visited in the last `days` days. */
  recentVisited: {
    method: 'GET',
    path: '/recent-visited',
    response: z.object({ days: z.number(), channels: z.array(z.unknown()) }),
  },
  /** One message of a conversation, with its attachments and nudge counts (the ZQL conversationMessage row). */
  message: {
    method: 'GET',
    path: '/:conversationId/message/:messageId',
    params: z.object({ conversationId: z.string(), messageId: z.string() }),
    response: z.record(z.string(), z.unknown()),
  },
  /** The conversation a message starts (the ZQL channelConversationsPaginatedV3 row). */
  byMessage: {
    method: 'GET',
    path: '/by-message/:messageId',
    params: z.object({ messageId: z.string() }),
    response: z.record(z.string(), z.unknown()),
  },
  /** The conversation's in-flight agent-progress signals. */
  agentProgress: {
    method: 'GET',
    path: '/:conversationId/agent-progress',
    params: conversationId,
    response: z.object({ success: z.literal(true), data: z.array(z.unknown()) }),
  },
  /** Cancels the agent's in-flight run; the answer is claw-auth's. The handler checks `agentSlug` itself (its own 400). */
  agentCancel: {
    method: 'POST',
    path: '/:conversationId/agent-cancel',
    params: conversationId,
    body: z.object({ agentSlug: z.unknown().optional() }),
    response: z.unknown(),
  },
  /**
   * A reply in a thread, JSON or multipart (`files` and their `thumbnails`; `fileMetadata` is a
   * JSON string mapping each file to its thumbnail and size). `content` is encrypted: the client
   * encrypts it under its transit key (manifest rule `POST /conversations/:conversationId/messages`
   * revision 4), the encryption service turns it into workspace-DEK ciphertext and derives the
   * facts below, which the reply decides on (length, bot command) and its side effects read.
   * The answer echoes the stored content, re-encrypted for the caller.
   */
  reply: {
    method: 'POST',
    path: '/:conversationId/messages',
    params: z.object({ conversationId: z.string() }),
    body: z.object({
      content: unreadableString().optional(),
      msgType: z.enum([MessageType.USER, MessageType.BOT]).optional(),
      visibleTo: z.string().nullable().optional(),
      fileMetadata: z.string().optional(),
      showInChannel: z
        .union([z.boolean(), z.enum(['true', 'false']).transform((value) => value === 'true')])
        .optional(),
    }),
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
