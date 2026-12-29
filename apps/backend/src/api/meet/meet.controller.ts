// DISABLED (go-live fa30d7-10): SAM's meet summary reaches the backend as plain text. Re-enable (uncomment) once it arrives as unreadableString() through an encrypting service.
export {};

// import { api } from '@xyne/spec';
// import { insertMeetCallbackSummaryMessage } from '@/bypassAcl/callServices';
// import { meetCallbackController } from '@/controllers/meetCallbackController';
// import { ContractError, controller } from '@/framework/api';
// import { meetLinkService } from '@/services/meetLinkService';
// import { logger } from '@/utils/logger';
// import { findMeetCallbackBotUser, findMeetCallbackChatConversation, findMeetCallbackTicket } from '@/bypassAcl/apiRouteServices';
//
//
// // ─── Google Meet processing (/meet/...): the SAM service's callback ────────────
//
// /** A payload SAM should never send: logged, answered as the route always has. */
// const invalidPayload = (issues: { message: string; path: PropertyKey[] }[]) => {
//   logger.warn('[MeetCallbackController] Invalid payload received', {
//     errors: issues.map((issue) => ({ path: issue.path.map(String).join('.'), message: issue.message })),
//   });
//   return new ContractError(400, { error: 'Invalid payload format' });
// };
//
// // DISABLED (go-live fa30d7-10): the body reaches the backend as plain text. Re-enable once its content fields are unreadableString() and the sender encrypts them.
// // /**
// //  * POST /meet/callback: SAM finished processing a Google Meet. Posts its result, as Markdown, in
// //  * the thread of the ticket (`xyneTicketId`) or chat conversation, as the Xyne Automatic bot.
// //  */
// // export const meetCallback = controller(api.meet.callback, { invalidRequest: invalidPayload }, async ({ query, body: payload }) => {
// //   try {
// //     const { xyneTicketId, workspaceId, threadId, meetCode } = query;
// // 
// //     logger.info('[MeetCallbackController] Received callback from SAM', {
// //       xyneTicketId,
// //       workspaceId,
// //       threadId,
// //       meetCode,
// //       status: payload.status,
// //     });
// // 
// //     if (!xyneTicketId) throw new ContractError(400, { error: 'Missing required parameter: xyneTicketId' });
// //     if (!workspaceId) throw new ContractError(400, { error: 'Missing required parameter: workspaceId' });
// //     if (!meetCode) throw new ContractError(400, { error: 'Missing required parameter: meetCode' });
// // 
// //     let targetConversationId: string | null = null;
// //     let targetWorkspaceId = workspaceId;
// //     const conversationIdFromPrefix = xyneTicketId.startsWith(meetLinkService.CHAT_CONVERSATION_PREFIX)
// //       && xyneTicketId.length > meetLinkService.CHAT_CONVERSATION_PREFIX.length
// //       ? xyneTicketId.slice(meetLinkService.CHAT_CONVERSATION_PREFIX.length)
// //       : null;
// // 
// //     const chatConversation = conversationIdFromPrefix
// //       ? await findMeetCallbackChatConversation(workspaceId, conversationIdFromPrefix)
// //       : null;
// //     if (chatConversation) {
// //       targetConversationId = chatConversation.conversationId;
// //     } else {
// //       const ticket = await findMeetCallbackTicket(workspaceId, xyneTicketId);
// //       if (!ticket) {
// //         logger.warn('[MeetCallbackController] Ticket or conversation not found', { xyneTicketId });
// //         throw new ContractError(404, { error: 'Ticket or conversation not found', xyneTicketId });
// //       }
// //       if (!ticket.conversationId) {
// //         logger.warn('[MeetCallbackController] Ticket has no conversation', { xyneTicketId });
// //         throw new ContractError(404, { error: 'Ticket has no associated conversation', xyneTicketId });
// //       }
// // 
// //       targetConversationId = ticket.conversationId;
// //       targetWorkspaceId = ticket.workspaceId;
// //     }
// // 
// //     if (!targetConversationId) {
// //       throw new ContractError(500, { error: 'Failed to resolve target conversation' });
// //     }
// // 
// //     // Format the message content as Markdown (matching Xyne call summary format)
// //     const messageContent = meetCallbackController.formatMeetResponseMarkdown(payload, meetCode);
// // 
// //     // Get the Xyne Automatic bot user for posting the message (same as call summaries)
// //     const botUser = await findMeetCallbackBotUser(workspaceId, targetWorkspaceId);
// //     if (!botUser) {
// //       logger.error('[MeetCallbackController] Xyne Automatic bot not found');
// //       throw new ContractError(500, { error: 'Bot user not found', message: 'Xyne Automatic bot is not registered' });
// //     }
// // 
// //     // SAM webhook → no HTTP tenant context. Open one from the resolved workspace so the system
// //     // message insert gets workspaceId stamped instead of leaking NULL.
// //     const message = await insertMeetCallbackSummaryMessage({
// //       workspaceId: targetWorkspaceId,
// //       conversationId: targetConversationId,
// //       senderId: botUser.id,
// //       content: messageContent,
// //       now: new Date(),
// //     });
// // 
// //     logger.info('[MeetCallbackController] Successfully posted SAM response to thread', {
// //       xyneTicketId,
// //       conversationId: targetConversationId,
// //       messageId: message.messageId,
// //     });
// // 
// //     return {
// //       success: true as const,
// //       message: 'Callback processed successfully',
// //       messageId: message.messageId,
// //       conversationId: targetConversationId,
// //     };
// //   } catch (error) {
// //     if (error instanceof ContractError) throw error;
// //     logger.error('[MeetCallbackController] Error processing callback:', error);
// //     throw new ContractError(500, { error: 'Internal server error', message: 'Failed to process callback' });
// //   }
// // });
