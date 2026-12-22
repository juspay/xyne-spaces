import { api } from '@xyne/spec';
import { insertMeetCallbackSummaryMessage } from '@/bypassAcl/callServices';
import { meetCallbackController } from '@/controllers/meetCallbackController';
import { ContractError, controller } from '@/framework/api';
import { meetLinkService } from '@/services/meetLinkService';
import { redisService } from '@/services/redisService';
import { MEET_CALLBACK_TTL_SECONDS, verifyMeetCallback } from '@/services/scopedTokenService';
import { logger } from '@/utils/logger';
import { createHash } from 'crypto';
import { findMeetCallbackBotUser, findMeetCallbackChatConversation, findMeetCallbackTicket } from '@/bypassAcl/apiRouteServices';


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
 * the thread of the ticket (`xyneTicketId`) or chat conversation, as the Xyne Automatic bot. Where is
 * read only from the signed `state` we gave SAM with the Meet, never from what the caller names; each
 * state posts each status once.
 */
export const meetCallback = controller(api.meet.callback, { invalidRequest: invalidPayload }, async ({ query, body: payload }) => {
  let postedKey: string | null = null;
  try {
    const state = verifyMeetCallback(query.state);
    if (!state) {
      logger.warn('[MeetCallbackController] Refused: no valid state');
      throw new ContractError(403, { error: 'Invalid or expired callback state' });
    }
    const { xyneTicketId, workspaceId, threadId, meetCode } = state;

    logger.info('[MeetCallbackController] Received callback from SAM', {
      xyneTicketId,
      workspaceId,
      threadId,
      meetCode,
      status: payload.status,
    });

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

    // Get the Xyne Automatic bot user for posting the message (same as call summaries)
    const botUser = await findMeetCallbackBotUser(workspaceId, targetWorkspaceId);
    if (!botUser) {
      logger.error('[MeetCallbackController] Xyne Automatic bot not found');
      throw new ContractError(500, { error: 'Bot user not found', message: 'Xyne Automatic bot is not registered' });
    }

    const once = `meet-callback:${createHash('sha256').update(query.state!).digest('hex')}:${payload.status}`;
    if (!(await redisService.set(once, '1', MEET_CALLBACK_TTL_SECONDS, true))) {
      throw new ContractError(409, { error: 'This result was already posted' });
    }
    postedKey = once;

    // SAM webhook → no HTTP tenant context. Open one from the resolved workspace so the system
    // message insert gets workspaceId stamped instead of leaking NULL.
    const message = await insertMeetCallbackSummaryMessage({
      workspaceId: targetWorkspaceId,
      conversationId: targetConversationId,
      senderId: botUser.id,
      content: messageContent,
      now: new Date(),
    });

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
    // Not posted after all: SAM may send it again.
    if (postedKey) await redisService.del(postedKey).catch(() => undefined);
    if (error instanceof ContractError) throw error;
    logger.error('[MeetCallbackController] Error processing callback:', error);
    throw new ContractError(500, { error: 'Internal server error', message: 'Failed to process callback' });
  }
});
