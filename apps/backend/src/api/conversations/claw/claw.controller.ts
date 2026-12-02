import { api, Unreadable, type DerivedFacts, type RouteResponse } from '@xyne/shared';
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
function storedContent(content: Unreadable<'string'>): string {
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
    return { ...answer, content: Unreadable.make('string', answer.content) };
  },
);
