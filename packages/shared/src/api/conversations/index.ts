import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';
import { claw } from './claw/index.js';

// ─── Conversations (/conversations/...): dashboard login. ───────────────────────────────
// The caller's thread list, recently visited conversations, a conversation or message looked
// up for mobile prefetch, Twin reply drafts, and a conversation's agent progress and cancel.
// Replying with files (POST /:conversationId/messages, multipart) is not here.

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
});
