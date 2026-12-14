import type { Prisma } from '@prisma/client';
import { api, type DerivedFacts, type RouteResponse } from '@xyne/spec';
import { clawReader } from '@/api/clawReader';
import { ConversationController } from '@/controllers/conversationController';
import type { DbConversation } from '@/database/db';
import { ContractError, controller } from '@/framework/api';
import { logger } from '@/utils/logger';

// ─── Conversation replies for the Claw MCP (/conversations/claw/...) ────────────
// Claw's `user-send-message` tool. The reply logic is ConversationController.reply, shared with
// the dashboard's POST /conversations/:conversationId/messages.

const conversations = new ConversationController();

type ReplyAnswer = RouteResponse<typeof api.conversations.claw.reply>;

/**
 * POST /conversations/claw/:conversationId/messages: a reply in a thread. The reply decides on
 * `derived` (length, bot command) and its side effects read the mention and link facts; the
 * answer echoes the stored content, which the response step re-encrypts for the caller.
 */
export const clawReply = controller(
  api.conversations.claw.reply,
  {
    // The message is stored under the caller's workspace DEK.
    encryption: { resolveWorkspaceId: async (req) => req.user!.workspaceId },
  },
  async ({ params, body, user, derived }, reply) => {
    if (!user) throw new ContractError(401, { error: 'Unauthorized' });
    let outcome: Awaited<ReturnType<ConversationController['reply']>>;
    try {
      outcome = await conversations.reply({
        conversationId: params.conversationId,
        content: body.content === undefined ? undefined : body.content,
        msgType: body.msgType,
        visibleTo: body.visibleTo,
        showInChannel: body.showInChannel === true,
        files: [],
        thumbnails: [],
        fileMetadata: undefined,
        user,
        derived: derived as DerivedFacts | undefined,
      });
    } catch (error) {
      logger.error('Error replying to conversation:', error);
      throw new ContractError(500, { error: 'Internal server error' });
    }
    if (outcome.status >= 400) throw new ContractError(outcome.status, outcome.body as ContractError['body']);
    reply.status(outcome.status);
    // reply() returns the message as db read it: its content is already the sealed value.
    return outcome.body as ReplyAnswer;
  },
);

// ─── The dashboard's other /conversations routes, with the Claw login ───────────
// The same ConversationController cores the Express routes (and the SDK dispatcher) run.

/** GET /conversations/claw/threads: one page of the caller's threads. */
export const clawUserThreads = controller(api.conversations.claw.threads, async ({ query, user }) =>
  conversations.userThreads({ params: {}, query, body: undefined, user }),
);

/** GET /conversations/claw/recent-visited: the recently visited channels' conversations. */
export const clawRecentVisited = controller(api.conversations.claw.recentVisited, async ({ user }) =>
  conversations.recentVisitedConversations({ params: {}, query: {}, body: undefined, user }),
);

/** POST /conversations/claw/reply-drafts/:draftId/approve */
export const clawApproveReplyDraft = controller(api.conversations.claw.approveReplyDraft, async ({ params, body, user }) =>
  conversations.approveDraft({ params, query: {}, body, user }),
);

/** POST /conversations/claw/reply-drafts/:draftId/decline: 200, or 204 when the draft is already gone. */
export const clawDeclineReplyDraft = controller(api.conversations.claw.declineReplyDraft, async ({ params, user }, reply) => {
  const declined = await conversations.declineDraft({ params, query: {}, body: undefined, user });
  if (declined !== undefined) return declined;
  reply.status(204);
  return null;
});

/** GET /conversations/claw/by-message/:messageId */
export const clawConversationByMessage = controller(api.conversations.claw.byMessage, async ({ params, user }) =>
  conversations.conversationByMessageId({ params, query: {}, body: undefined, user }),
);

/** GET /conversations/claw/:conversationId/message/:messageId */
export const clawConversationMessage = controller(api.conversations.claw.message, async ({ params, user }) =>
  conversations.conversationMessage({ params, query: {}, body: undefined, user }),
);

/** GET /conversations/claw/:conversationId/agent-progress */
export const clawAgentProgress = controller(api.conversations.claw.agentProgress, async ({ params, user }) =>
  conversations.agentProgress({ params, query: {}, body: undefined, user }),
);

/** POST /conversations/claw/:conversationId/agent-cancel: claw-auth's answer, passed through. */
export const clawAgentCancel = controller(api.conversations.claw.agentCancel, async ({ params, body, user }) =>
  conversations.cancelAgent({ params, query: {}, body, user }),
);

// ─── Conversation reads for Claw's tools (meta, latest-by-channel, list) ────────

/** The columns the reads answer: never the sealed `*_md` copies (`list` adds the opening message's on request). */
const META_COLUMNS = {
  conversationId: true,
  channelId: true,
  createdBy: true,
  initialMessageId: true,
  parentMessageId: true,
  ticketId: true,
  callId: true,
  replyCount: true,
  pinned: true,
  lastActivityAt: true,
  createdAt: true,
} as const;

type MetaRow = DbConversation<{ select: typeof META_COLUMNS }>;

const toMeta = ({ lastActivityAt, createdAt, ...row }: MetaRow) => ({
  ...row,
  lastActivityAt: lastActivityAt.toISOString(),
  createdAt: createdAt.toISOString(),
});

/** GET /conversations/claw/meta?ids=: the conversations of `ids` the caller can see. */
export const clawConversationMeta = controller(api.conversations.claw.meta, async ({ query, user }) => {
  const reader = clawReader(user);
  const rows = await reader.db.conversation.findMany({ where: await reader.scope('conversation', { conversationId: { in: query.ids } }), select: META_COLUMNS });
  return { conversations: rows.map(toMeta) };
});

/** GET /conversations/claw/list: one page of the caller's conversations, most recently active first. */
export const clawListConversations = controller(
  api.conversations.claw.list,
  // initialMessageMd is stored encrypted.
  { encryptAnswer: true },
  async ({ query, user }) => {
    const reader = clawReader(user);
    const { channelIds, callIds, pinned, since, until, before } = query;
    const withInitialMessage = query.withInitialMessage === 'true';
    const lastActivityAt = {
      ...(since ? { gte: since } : {}),
      ...(until ? { lte: until } : {}),
      ...(before ? { lt: before } : {}),
    };
    const rows = await reader.db.conversation.findMany({
      where: await reader.scope<Prisma.ConversationWhereInput>('conversation', {
        ...(channelIds ? { channelId: { in: channelIds } } : {}),
        ...(callIds ? { callId: { in: callIds } } : {}),
        ...(pinned ? { pinned: pinned === 'true' } : {}),
        ...(Object.keys(lastActivityAt).length > 0 ? { lastActivityAt } : {}),
      }),
      orderBy: { lastActivityAt: 'desc' },
      take: query.limit,
      skip: query.offset,
      select: { ...META_COLUMNS, initial_message_md: withInitialMessage },
    });
    return {
      conversations: rows.map(({ initial_message_md, ...row }) => ({
        ...toMeta(row),
        ...(withInitialMessage ? { initialMessageMd: initial_message_md ?? null } : {}),
      })),
    };
  },
);
