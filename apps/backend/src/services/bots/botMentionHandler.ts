import { logger } from '@/utils/logger';
import { UserType } from '@xyne/shared';
import { type UnreadableString } from '@xyne/spec';
import { executionOrchestrator } from '@/bots/unified/orchestrator/execution-orchestrator';
import { typingService } from '@/services/typingService';
import { botCatalog } from '@/bots/unified/catalog/bot-catalog';
import { db } from '@/database/client';
import type { BotDefinition } from '@/bots/unified/types/unified-bot';
import { MessagesSideEffectHandler } from '@/zero/side-effects/tables/messages-handler';

export interface BotMentionInfo {
  botUserId: string;
  botId: string;
  botDefinition: BotDefinition;
}

/**
 * Filter a message's @mentioned user IDs (a fact of its sealed content) to BOT users,
 * and resolve each to its bot catalog entry via DB user id.
 */
export async function extractBotMentions(mentions: string[]): Promise<BotMentionInfo[]> {
  if (mentions.length === 0) return [];

  const users = await db.user.findMany({
    where: { id: { in: mentions }, userType: UserType.BOT },
    select: { id: true },
  });

  const botMentions: BotMentionInfo[] = [];
  for (const user of users) {
    const botEntry = botCatalog.getAll().find(
      e => botCatalog.getDbUserId(e.definition.id) === user.id
    );
    if (botEntry) {
      botMentions.push({
        botUserId: user.id,
        botId: botEntry.definition.id,
        botDefinition: botEntry.definition,
      });
    }
  }
  return botMentions;
}

export interface BotMentionExecutionParams {
  bot: { botUserId: string; botId: string; botDefinition: BotDefinition };
  message: { messageId: string; senderId: string; content: UnreadableString; conversationId: string };
  conversation: { channelId: string; initialMessageId: string | null };
  /** The question the bot is asked: composed from the sealed message, or a plain fallback. */
  question: UnreadableString | string;
  sender: { name: string; userType?: string } | null;
  channelParticipants: Array<{ userId: string; user: { email: string; name: string } }>;
}

/**
 * Execute a bot in response to an @mention or thread reply.
 * Handles typing indicator lifecycle, orchestrator invocation, and stream draining.
 * Mirrors the pattern used in conversationController → botProcessor.
 */
export async function executeBotForMention({
  bot,
  message,
  conversation,
  question,
  sender,
  channelParticipants,
}: BotMentionExecutionParams): Promise<void> {
  const { botUserId, botId, botDefinition } = bot;

  const botTypingUser = {
    userId: botUserId,
    userName: botDefinition.name,
    userEmail: botDefinition.email,
  };

  const typingUsers = await typingService.startTypingInConversation(
    message.conversationId,
    botTypingUser
  );
  await typingService.broadcastTypingUpdate(
    message.conversationId,
    typingUsers,
    false,
    'typing_start'
  );

  try {
    const senderEmail = channelParticipants.find(p => p.userId === message.senderId)?.user.email;
    const result = await executionOrchestrator.execute({
      botId: botDefinition.id,
      message: question,
      channelId: conversation.channelId,
      conversationId: message.conversationId,
      userMessageId: message.messageId,
      userId: message.senderId,
      userName: sender?.name,
      userEmail: senderEmail,
      sessionId: message.conversationId,
    });

    if (result.stream) {
      const handler = new MessagesSideEffectHandler({ userID: botUserId, workspaceId: '', role: '', orgRole: '', memberId: '' });
      for await (const event of result.stream) {
        if (event.type === 'error') {
          logger.error('[BOT-MENTION] Bot error event', {
            botId,
            messageId: message.messageId,
            error: event.error,
          });
        }
        if (event.type === 'done' && event.messageId) {
          handler.onInsert({ entityId: event.messageId, entityType: 'messages', operation: 'insert' })
            .catch(err => logger.error('[BOT-MENTION] Side-effect handler error:', err));
        }
      }
    }
  } catch (botExecutionError) {
    logger.error('[BOT-MENTION] Bot execution failed', {
      botId,
      messageId: message.messageId,
      error: botExecutionError,
    });
  } finally {
    const remainingTypingUsers = await typingService.stopTypingInConversation(
      message.conversationId,
      botUserId
    );
    await typingService.broadcastTypingUpdate(
      message.conversationId,
      remainingTypingUsers,
      false,
      'typing_stop'
    );
  }
}
