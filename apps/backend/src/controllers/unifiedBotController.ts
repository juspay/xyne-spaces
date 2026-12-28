/**
 * Unified Bot Controller
 *
 * Unified API controller for all bot operations.
 * Delegates to the ExecutionOrchestrator for bot execution.
 */

import { MessageType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { ContractError, controller, stream } from '@/framework/api';
import {
  executionOrchestrator,
  unifiedDMService,
  type BotEvent,
} from '@/bots/unified/index.js';
import { ConversationRepository } from '@/database/repositories/conversationRepository';
import { MessageRepository } from '@/database/repositories/messageRepository';
import {logger} from '@/utils/logger';
import { messageMetadataService } from '@/services/messageMetadataService';

const conversationRepository = new ConversationRepository();
const messageRepository = new MessageRepository();

// listBots and getBot are typed routes now (src/api/bots).

/**
 * POST /bots/:botId/chat: chat with a bot in the caller's DM with it (streaming SSE response).
 * The message is posted in a new conversation, then the bot's events are streamed.
 */
export const chatWithBot = controller(
  api.bots.chat,
  {
    // A missing or empty `message`: the chat's own 400, as before.
    invalidRequest: () => new ContractError(400, { success: false, error: 'Message is required' }),
  },
  async (input) => {
    const { botId } = input.params;
    const { message } = input.body;
    const facts = input.derived?.fields.message;
    const user = input.user;

    if (!user?.id) {
      throw new ContractError(401, {
        success: false,
        error: 'Authentication required',
      });
    }

    if (facts?.textIsEmpty) {
      throw new ContractError(400, { success: false, error: 'Message is required' });
    }

    let channelId: string;
    let conversationId: string;
    let userMessageId: string;
    try {
      // Get or create DM channel
      const channel = await unifiedDMService.getOrCreateBotDMByBotId(user.id, botId, user.workspaceId);
      if (!channel) {
        throw new ContractError(404, {
          success: false,
          error: `Bot not found: ${botId}`,
        });
      }

      // Create conversation for the message
      const conversation = await conversationRepository.create({
        channelId: channel.id,
        createdBy: user.id,
        initialMessageId: 'temp', // Will be updated after message creation
      });

      // Create user message
      const userMessage = await messageRepository.create({
        conversationId: conversation.conversationId,
        senderId: user.id,
        content: message,
        msgType: MessageType.USER,
        contentLength: facts?.textLength,
      });

      // Update conversation with the actual initial message ID
      await conversationRepository.update(conversation.conversationId, {
        initialMessageId: userMessage.messageId,
      });
      await messageMetadataService.syncInitialMessageMd(conversation.conversationId);

      channelId = channel.id;
      conversationId = conversation.conversationId;
      userMessageId = userMessage.messageId;
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('[UnifiedBotController] Error chatting with bot:', error);
      throw new ContractError(500, {
        success: false,
        error: 'Failed to chat with bot',
      });
    }

    return stream(async (res) => {
      try {
        // Set up SSE response
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');

        // Send message_created event with channelId and conversationId
        // This is critical for the frontend to know where to navigate
        const messageCreatedEvent = {
          type: 'message_created',
          channelId,
          conversationId,
          messageId: userMessageId,
        };
        res.write(`data: ${JSON.stringify(messageCreatedEvent)}\n\n`);

        // Execute bot
        const result = await executionOrchestrator.execute({
          botId,
          message,
          channelId,
          conversationId,
          userMessageId,
          userId: user.id,
          userEmail: user.email,
          userName: user.name,
        });

        if (result.stream) {
          // Stream events to client
          for await (const event of result.stream) {
            const sseData = formatEventForSSE(event);
            // Inject channelId and conversationId into done event for navigation
            if (event.type === 'done') {
              sseData.channelId = channelId;
              sseData.conversationId = conversationId;
            }
            res.write(`data: ${JSON.stringify(sseData)}\n\n`);

            // Check if client disconnected
            if (res.closed) {
              break;
            }
          }
        }

        // Send done signal
        res.write('data: [DONE]\n\n');
        res.end();
      } catch (error) {
        logger.error('[UnifiedBotController] Error chatting with bot:', error);

        // If headers not sent, send error response
        if (!res.headersSent) {
          res.status(500).json({
            success: false,
            error: 'Failed to chat with bot',
          });
        } else {
          // Headers already sent, write error as SSE
          res.write(`data: ${JSON.stringify({ type: 'error', error: 'Internal server error' })}\n\n`);
          res.end();
        }
      }
    });
  },
);

/**
 * Execute/trigger a bot (async queue-based execution)
 * POST /api/bots/:botId/execute
 */
export const executeBot = controller(api.bots.execute, async (input) => {
  try {
    const { botId } = input.params;
    const channelId = input.body?.channelId;
    const conversationId = input.body?.conversationId;
    const facts = input.derived?.fields['parameters.message'];
    const message = facts?.textIsEmpty ? undefined : input.body?.parameters?.message;
    const user = input.user;

    if (!user?.id) {
      throw new ContractError(401, {
        success: false,
        error: 'Authentication required',
      });
    }

    if (!channelId || !conversationId) {
      throw new ContractError(400, {
        success: false,
        error: 'channelId and conversationId are required',
      });
    }

    // Create a trigger message
    const triggerMessage = await messageRepository.create({
      conversationId: conversationId as string,
      senderId: user.id,
      content: message || `@${botId}`,
      msgType: MessageType.USER,
      contentLength: message ? facts?.textLength : undefined,
    });

    // Execute via orchestrator
    const result = await executionOrchestrator.execute({
      botId,
      message: message || '',
      channelId: channelId as string,
      conversationId: conversationId as string,
      userMessageId: triggerMessage.messageId,
      userId: user.id,
      userEmail: user.email,
      userName: user.name,
    });

    return {
      success: true as const,
      data: {
        executionId: triggerMessage.messageId,
        botId,
        channelId,
        conversationId: conversationId as string,
        status: result.isStreaming ? ('streaming' as const) : ('queued' as const),
      },
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[UnifiedBotController] Error executing bot:', error);
    throw new ContractError(500, {
      success: false,
      error: 'Failed to execute bot',
    });
  }
});

/**
 * Format BotEvent for SSE response
 */
function formatEventForSSE(event: BotEvent): Record<string, unknown> {
  switch (event.type) {
    case 'content':
      return {
        type: 'content',
        content: event.content,
        messageId: event.messageId,
      };

    case 'tool_input':
      return {
        type: 'tool_input',
        toolName: event.toolName,
        toolInput: event.toolInput,
        messageId: event.messageId,
      };

    case 'tool_output':
      return {
        type: 'tool_output',
        toolOutput: event.toolOutput,
        toolName: event.toolName,
        messageId: event.messageId,
      };

    case 'sealed_content':
      // The reply is stored sealed; the client gets the message through Zero, never its text here.
      return { type: 'sealed_content', messageId: event.messageId };

    case 'message_created':
      return {
        type: 'message_created',
        messageId: event.messageId,
        channelId: event.channelId,
        conversationId: event.conversationId,
      };

    case 'done':
      return {
        type: 'done',
        messageId: event.messageId,
        toolOutputs: event.toolOutputs,
      };

    case 'error':
      return {
        type: 'error',
        error: event.error,
        messageId: event.messageId,
      };

    default:
      return event;
  }
}
