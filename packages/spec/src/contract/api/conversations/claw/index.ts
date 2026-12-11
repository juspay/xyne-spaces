import { route } from '../../../../core/api-route.js';
import { derive } from '../../../../core/extractors.js';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { z } from 'zod';
import { MessageType } from '../../../enums.js';
import { clawPage, commaList, dateish } from '../../claw-query.js';

// ── Conversations for the Claw MCP (/conversations/claw), app login ──
// The reply (its `user-send-message` tool), and the dashboard's other /conversations routes with
// the same logic (ConversationController). (The old REST reply route, POST
// /conversations/:conversationId/messages, was removed: no client called it; the dashboard sends
// messages through Zero.) And the conversation reads of Claw's tools: meta, list.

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

/** A row as the dashboard's route answers it (a serialized Zero row): passed through whole. */
const row = z.record(z.string(), z.unknown());

/** A conversation's own columns (never its sealed `*_md` copies); times as ISO strings. */
const conversationMeta = z.object({
  conversationId: z.string(),
  channelId: z.string(),
  createdBy: z.string(),
  initialMessageId: z.string(),
  parentMessageId: z.string().nullable(),
  ticketId: z.string().nullable(),
  callId: z.string().nullable(),
  replyCount: z.number(),
  pinned: z.boolean(),
  lastActivityAt: z.string(),
  createdAt: z.string(),
});

/** `/conversations/claw`. Key order is the mount order: the literal paths before `/:conversationId/...`. */
export const claw = route('/claw', {
  /**
   * The caller's threads, one page (`limit` 1-50, default 10; `cursor` from the last page; `sort`
   * `sections` or `recent`). The query is checked by the handler, as on /conversations/threads.
   */
  threads: {
    method: 'GET',
    path: '/threads',
    query: z.object({ limit: z.unknown().optional(), cursor: z.unknown().optional(), sort: z.unknown().optional() }),
    response: z.object({ threads: z.array(row), nextCursor: z.string().nullable(), hasMore: z.boolean() }),
  },
  /** The latest conversations and full threads of every channel the caller visited in the last N days. */
  recentVisited: {
    method: 'GET',
    path: '/recent-visited',
    response: z.object({ days: z.number(), channels: z.array(row) }),
  },
  /** Approve the caller's twin reply draft (optionally edited); claw-auth posts it. */
  approveReplyDraft: {
    method: 'POST',
    path: '/reply-drafts/:draftId/approve',
    params: z.object({ draftId: z.string().min(1) }),
    body: z.object({ editedMessage: z.unknown().optional() }),
    response: z.object({
      success: z.literal(true),
      posted: z.object({ channelId: z.string(), conversationId: z.string().optional() }).optional(),
    }),
  },
  /** Decline the caller's twin reply draft: 200 `{ success: true }`, or 204 when it is already gone. */
  declineReplyDraft: {
    method: 'POST',
    path: '/reply-drafts/:draftId/decline',
    params: z.object({ draftId: z.string().min(1) }),
    response: z.object({ success: z.literal(true) }).nullable(),
  },
  /** A conversation by one of its messages, as a channelConversationsPaginatedV3 row. */
  byMessage: {
    method: 'GET',
    path: '/by-message/:messageId',
    params: z.object({ messageId: z.string().min(1) }),
    response: row,
  },
  /** The conversations of `ids` (up to 200) the caller can see; the others are left out. */
  meta: {
    method: 'GET',
    path: '/meta',
    query: z.object({ ids: commaList(200) }),
    response: z.object({ conversations: z.array(conversationMeta) }),
  },
  /**
   * The caller's visible conversations, most recently active first, filtered by channels, calls,
   * `pinned` and last activity (`since` ≤ it ≤ `until`, `before` < it: ISO times); `limit` 1-500
   * (default 50), `offset`. `withInitialMessage=true` adds the opening message's sealed markdown.
   */
  list: {
    method: 'GET',
    path: '/list',
    query: z.object({
      channelIds: commaList(200).optional(),
      callIds: commaList(200).optional(),
      pinned: z.enum(['true', 'false']).optional(),
      since: z.coerce.date().optional(),
      until: z.coerce.date().optional(),
      before: z.coerce.date().optional(),
      withInitialMessage: z.enum(['true', 'false']).optional(),
      ...clawPage(500, 50),
    }),
    response: z.object({
      conversations: z.array(conversationMeta.extend({ initialMessageMd: unreadableString().nullable().optional() })),
    }),
  },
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
  /** One message of a conversation, as a conversationMessage row (attachments, nudge counts). */
  message: {
    method: 'GET',
    path: '/:conversationId/message/:messageId',
    params: z.object({ conversationId: z.string().min(1), messageId: z.string().min(1) }),
    response: row,
  },
  /** The conversation's in-flight agent-progress signals. */
  agentProgress: {
    method: 'GET',
    path: '/:conversationId/agent-progress',
    params: z.object({ conversationId: z.string().min(1) }),
    response: z.object({ success: z.literal(true), data: z.array(row) }),
  },
  /** Cancel the conversation's in-flight run of agent `agentSlug` (claw-auth); answers claw-auth's JSON. */
  agentCancel: {
    method: 'POST',
    path: '/:conversationId/agent-cancel',
    params: z.object({ conversationId: z.string().min(1) }),
    body: z.object({ agentSlug: z.unknown().optional() }),
    response: row,
  },
});
