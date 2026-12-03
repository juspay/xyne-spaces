/**
 * Unified Bot Controller
 *
 * Unified API controller for all bot operations.
 * Delegates to the ExecutionOrchestrator for bot execution.
 */

import { api, MessageType } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import {
  executionOrchestrator,
} from '@/bots/unified/index.js';
import { MessageRepository } from '@/database/repositories/messageRepository';
import {logger} from '@/utils/logger';

const messageRepository = new MessageRepository();

// listBots and getBot are typed routes now (src/api/bots).

/**
 * Execute/trigger a bot (async queue-based execution)
 * POST /api/bots/:botId/execute
 */
export const executeBot = controller(api.bots.execute, async (input) => {
  try {
    const { botId } = input.params;
    const channelId = input.body?.channelId;
    const conversationId = input.body?.conversationId;
    const parameters = input.body?.parameters as Record<string, any> | undefined;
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
      content: parameters?.message || `@${botId}`,
      msgType: MessageType.USER,
    });

    // Execute via orchestrator
    const result = await executionOrchestrator.execute({
      botId,
      message: parameters?.message || '',
      channelId: channelId as string,
      conversationId: conversationId as string,
      userMessageId: triggerMessage.messageId,
      userId: user.id,
      userEmail: user.email,
      userName: user.name,
      parameters,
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
