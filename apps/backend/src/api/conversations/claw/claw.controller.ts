import { api, UnreadableString, type DerivedFacts, type RouteResponse } from '@xyne/shared';
import { ConversationController } from '@/controllers/conversationController';
import { ContractError, controller } from '@/framework/api';
import { logger } from '@/utils/logger';
import { unwrapForWrite } from '@/zero/unreadableTransaction';

// ─── Conversation replies for the Claw MCP (/conversations/claw/...) ────────────
// Claw's `user-send-message` tool. The reply logic is ConversationController.reply, shared with
// the dashboard's POST /conversations/:conversationId/messages.

const conversations = new ConversationController();

type ReplyAnswer = RouteResponse<typeof api.conversations.claw.reply>;

/**
 * The content as it is stored, opened at the write boundary (unwrapForWrite, messages.content):
 * workspace-DEK ciphertext when claw's call came through the transit proxy, else plaintext.
 */
function storedContent(content: UnreadableString): string {
  return (unwrapForWrite('messages', { content }) as { content: string }).content;
}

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
        content: body.content === undefined ? undefined : storedContent(body.content),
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
    const answer = outcome.body as Omit<ReplyAnswer, 'content'> & { content: string };
    return { ...answer, content: UnreadableString.make(answer.content) };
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
