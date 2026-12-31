import { api } from '@xyne/spec';
import { MessageType } from '@xyne/shared';
import { runAsApp } from '@/apps/system/runAsApp';
import { SystemAppUnavailableError } from '@/bypassAcl/systemAppServices';
import { db } from '@/database/client';
import { repositories } from '@/database/repositories';
import { meetCallbackController } from '@/controllers/meetCallbackController';
import { ContractError, controller } from '@/framework/api';
import { meetLinkService } from '@/services/meetLinkService';
import { logger } from '@/utils/logger';
import { findMeetCallbackChatConversation, findMeetCallbackTicket } from '@/bypassAcl/apiRouteServices';


// ─── Google Meet processing (/meet/...): the SAM service's callback ────────────

/** A payload SAM should never send: logged, answered as the route always has. */
const invalidPayload = (issues: { message: string; path: PropertyKey[] }[]) => {
  logger.warn('[MeetCallbackController] Invalid payload received', {
    errors: issues.map((issue) => ({ path: issue.path.map(String).join('.'), message: issue.message })),
  });
  return new ContractError(400, { error: 'Invalid payload format' });
};

/**
 * POST /meet/callback: SAM finished processing a Google Meet. Posts its result, as Markdown, in
 * the thread of the ticket (`xyneTicketId`) or chat conversation, as the Xyne Automatic app.
 */
export const meetCallback = controller(api.meet.callback, { invalidRequest: invalidPayload }, async ({ query, body: payload }) => {
  try {
    const { xyneTicketId, workspaceId, threadId, meetCode } = query;

    logger.info('[MeetCallbackController] Received callback from SAM', {
      xyneTicketId,
      workspaceId,
      threadId,
      meetCode,
      status: payload.status,
    });

    if (!xyneTicketId) throw new ContractError(400, { error: 'Missing required parameter: xyneTicketId' });
    if (!workspaceId) throw new ContractError(400, { error: 'Missing required parameter: workspaceId' });
    if (!meetCode) throw new ContractError(400, { error: 'Missing required parameter: meetCode' });

    let targetConversationId: string | null = null;
    let targetWorkspaceId = workspaceId;
    const conversationIdFromPrefix = xyneTicketId.startsWith(meetLinkService.CHAT_CONVERSATION_PREFIX)
      && xyneTicketId.length > meetLinkService.CHAT_CONVERSATION_PREFIX.length
      ? xyneTicketId.slice(meetLinkService.CHAT_CONVERSATION_PREFIX.length)
      : null;

    const chatConversation = conversationIdFromPrefix
      ? await findMeetCallbackChatConversation(workspaceId, conversationIdFromPrefix)
      : null;
    if (chatConversation) {
      targetConversationId = chatConversation.conversationId;
    } else {
      const ticket = await findMeetCallbackTicket(workspaceId, xyneTicketId);
      if (!ticket) {
        logger.warn('[MeetCallbackController] Ticket or conversation not found', { xyneTicketId });
        throw new ContractError(404, { error: 'Ticket or conversation not found', xyneTicketId });
      }
      if (!ticket.conversationId) {
        logger.warn('[MeetCallbackController] Ticket has no conversation', { xyneTicketId });
        throw new ContractError(404, { error: 'Ticket has no associated conversation', xyneTicketId });
      }

      targetConversationId = ticket.conversationId;
      targetWorkspaceId = ticket.workspaceId;
    }

    if (!targetConversationId) {
      throw new ContractError(500, { error: 'Failed to resolve target conversation' });
    }

    // Format the message content as Markdown (matching Xyne call summary format)
    const messageContent = meetCallbackController.formatMeetResponseMarkdown(payload, meetCode);

    // Posted by the Xyne Automatic app, under the ACLs (system.meet_summary:write), in the one
    // conversation this authenticated callback names. SAM's results can run past the message
    // repository's 10k-character cap, so it is written directly, as before.
    const conversationId = targetConversationId;
    let message: { messageId: string };
    try {
      message = await runAsApp(
        { app: 'xyne-automatic', workspaceId: targetWorkspaceId, subject: { meetConversation: conversationId } },
        async ({ appUserId }) => {
          const created = await db.message.create({
            data: {
              conversationId,
              workspaceId: targetWorkspaceId,
              senderId: appUserId,
              content: messageContent,
              msgType: MessageType.BOT,
              metadata: { contentFormat: 'markdown', messageSubtype: 'call_summary' },
            },
            select: { messageId: true },
          });
          await repositories.conversations.incrementReplyCount(conversationId);
          return created;
        },
      );
    } catch (error) {
      if (!(error instanceof SystemAppUnavailableError)) throw error;
      logger.error('[MeetCallbackController] Xyne Automatic app unavailable', { error: error.message });
      throw new ContractError(500, { error: 'Bot user not found', message: 'Xyne Automatic bot is not registered' });
    }

    logger.info('[MeetCallbackController] Successfully posted SAM response to thread', {
      xyneTicketId,
      conversationId: targetConversationId,
      messageId: message.messageId,
    });

    return {
      success: true as const,
      message: 'Callback processed successfully',
      messageId: message.messageId,
      conversationId: targetConversationId,
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[MeetCallbackController] Error processing callback:', error);
    throw new ContractError(500, { error: 'Internal server error', message: 'Failed to process callback' });
  }
});
