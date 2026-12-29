import { z } from 'zod/v3';
import { MessageType } from '@xyne/shared';
import { BaseActionStep, variableRef } from '@xyne/workflow-sdk';
import type { StepExecutionContext } from '@xyne/workflow-sdk';
import { conversationService } from '@/services/conversationService';
import { getAutomationsBotUserId } from '@/automations/steps/automations-bot';
import { logger } from '@/utils/logger';
import { MessagesSideEffectHandler } from '@/zero/side-effects/tables/messages-handler';
import { buildUserQueryContext } from '@/utils/queryContext';
import { repositories } from '@/database/repositories';
import { workflowCardSchema } from '@/services/workflowChat/adapters/spaces/cards';
import { spacesChatAdapter } from '@/services/workflowChat/adapters/spaces/spacesChatAdapter';
import { workspaceOf } from '../context';
import { conversationIssues } from '../validation';
import { sealedText, sealedTextField } from '../../../encryption/sealedInput';
import type { Checked, ConfigIssue } from '../validation';

const ReplyOnMessageConfigSchema = z.object({
  conversationId: variableRef(z.string().min(1)),
  // The reply's text: sealed in the definition, so the worker posts it without reading it.
  content: sealedTextField(),
  flowJSON: workflowCardSchema.optional(),
  messageId: variableRef(z.string().min(1))
    .optional()
    .describe('A card this run posted earlier, to replace with this flowJSON instead of posting a new one'),
});

const ReplyOnMessageOutputSchema = z.object({
  messageId: z.string(),
  conversationId: z.string(),
  channelId: z.string(),
});

interface ReplyOnMessageOutput extends Record<string, unknown> {
  messageId: string;
  conversationId: string;
  channelId: string;
}

export class ReplyOnMessageStep extends BaseActionStep<
  typeof ReplyOnMessageConfigSchema,
  ReplyOnMessageOutput
> {
  readonly type = 'REPLY_ON_MESSAGE';
  readonly configSchema = ReplyOnMessageConfigSchema;
  readonly outputSchema = ReplyOnMessageOutputSchema;
  readonly name = 'Reply on a message';
  readonly description =
    'Posts a reply into an existing conversation as the Automations bot. In the thread of a run started with /workflow, it can be a FlowJSON card.';
  readonly category = 'messaging';
  readonly icon = 'Reply';

  validateConfig(ctx: Checked<{ conversationId?: string }>): Promise<ConfigIssue[]> {
    return conversationIssues(ctx, 'conversationId', ctx.known.conversationId);
  }

  async execute(
    config: z.infer<typeof ReplyOnMessageConfigSchema>,
    ctx: StepExecutionContext,
  ): Promise<ReplyOnMessageOutput> {
    // The worker runs with no workspace scope, so the conversation must be checked here.
    const workspaceId = workspaceOf(ctx, this.type);
    const conversation = await repositories.conversations.findByIdAndWorkspace(config.conversationId as string, workspaceId);
    if (!conversation) throw new Error(`Conversation ${String(config.conversationId)} not found`);
    // Sealed text goes in as an UnreadableString: conversationService stores it as it is and
    // takes mentions and emojis from its facts (encryption service), never from the text.
    const content = await sealedText(config.content, { workspaceId, field: 'content' });
    if (config.flowJSON) {
      const readableText = typeof content === 'string' ? content : undefined;
      const card = await spacesChatAdapter.postWorkflowCard({ ...ctx.runtime, stepType: this.type }, conversation.conversationId, config.flowJSON, readableText, config.messageId as string | undefined);
      if (card) return { messageId: card.messageId, conversationId: card.conversationId, channelId: conversation.channelId };
    }
    const senderId = await getAutomationsBotUserId(workspaceOf(ctx, this.type));

    const result = await conversationService.addMessageToConversation({
      conversationId: config.conversationId as string,
      userId: senderId,
      content,
      msgType: MessageType.BOT,
      isBot: true,
      metadata: { contentFormat: 'markdown' },
      emitsMessageReceivedViaSideEffects: true,
    });

    // Fire the message side-effect so mentions create notifications + activities (and unread counts).
    // conversationService does not trigger this internally. Best-effort: the message is already persisted.
    try {
      const queryCtx = await buildUserQueryContext(senderId);
      new MessagesSideEffectHandler(queryCtx)
        .onInsert({
          entityId: result.message.messageId,
          entityType: 'messages',
          operation: 'insert',
        })
        .catch((err) => logger.error('[REPLY_ON_MESSAGE] Message side-effect handler error', err));
    } catch (err) {
      logger.error('[REPLY_ON_MESSAGE] Failed to trigger message side-effects', err);
    }

    return {
      messageId: result.message.messageId,
      conversationId: result.conversation.conversationId,
      channelId: result.conversation.channelId,
    };
  }
}
