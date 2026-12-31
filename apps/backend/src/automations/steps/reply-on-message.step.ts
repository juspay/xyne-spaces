import type { UnreadableString } from '@xyne/spec';
import { authorCanSeeChannel } from '../util/author-access';
import { z } from 'zod';
import { MessageType } from '@xyne/shared';
import { BaseActionStep } from './base-step';
import { StepCategory } from '../types/categories';
import { variableRef } from '../engine/variable-ref';
import type { AutomationContext } from '../types/context';
import { conversationService } from '@/services/conversationService';
import { db } from '@/database/client';
import { runAsAutomationsApp } from './automations-app';
import { logger } from '@/utils/logger';
import { MessagesSideEffectHandler } from '@/zero/side-effects/tables/messages-handler';
import { buildUserQueryContext } from '@/utils/queryContext';
import {
  agentAttachmentsFromContext,
  uploadAgentAttachments,
} from '../services/agent-attachment.service';
import { removeUnclaimedAutomationDeliveryFiles } from '../services/automation-template.service';

const ReplyOnMessageConfigSchema = z.object({
  conversationId: variableRef(z.string().min(1)),
  content: variableRef(z.string().min(1)),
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
  override readonly unreadableTextFields = ['content'] as const;
  readonly configSchema = ReplyOnMessageConfigSchema;
  readonly outputSchema = ReplyOnMessageOutputSchema;
  readonly name = 'Reply on a message';
  readonly description = 'Posts a reply into an existing conversation.';
  readonly category = StepCategory.MESSAGING;
  readonly icon = 'Reply';
  // Opens the automations app's run itself, around its own writes.
  override readonly appRun = 'step' as const;

  async execute(
    config: z.infer<typeof ReplyOnMessageConfigSchema>,
    context: AutomationContext,
  ): Promise<ReplyOnMessageOutput> {
    const target = await db.conversation.findFirst({
      where: { conversationId: config.conversationId as string, workspaceId: context.automation.workspaceId },
      select: { channelId: true },
    });
    if (!target) {
      throw new Error(`[ReplyOnMessageStep] conversation ${String(config.conversationId)} not found in this workspace`);
    }
    if (
      !(await authorCanSeeChannel(
        target.channelId,
        context.automation.createdById,
        context.automation.workspaceId,
      ))
    ) {
      throw new Error(`[ReplyOnMessageStep] conversation is in a private channel the automation author is not in`);
    }

    const uploadedFiles = await uploadAgentAttachments({
      attachments: agentAttachmentsFromContext(context),
      automationId: context.automation.id,
    });

    // Posted by the automations app, as itself, under the ACLs: in the conversation's channel only
    // while the automation's author can see it.
    let result: Awaited<ReturnType<typeof conversationService.addMessageToConversation>>;
    let senderId: string;
    try {
      ({ result, senderId } = await runAsAutomationsApp(context, async (appUserId) => ({
        senderId: appUserId,
        result: await conversationService.addMessageToConversation({
          conversationId: config.conversationId as string,
          userId: appUserId,
          // An UnreadableString when the template uses the trigger email's text (unreadableTextFields).
          content: config.content as string | UnreadableString,
          msgType: MessageType.BOT,
          isBot: true,
          metadata: { contentFormat: 'markdown' },
          uploadedFiles,
          emitsMessageReceivedViaSideEffects: true,
        }),
      })));
    } catch (error) {
      await removeUnclaimedAutomationDeliveryFiles(uploadedFiles);
      throw error;
    }

    // Fire the message side-effect so automation-posted mentions create
    // notifications + activities (and unread counts / app-mention events).
    // conversationService does not trigger this internally, so without it the
    // entire side-effect pipeline is skipped. Mirrors the app/bot reply path in
    // apps/core/conversationUtils.ts (findOrCreateConversation). The whole
    // block is best-effort: a failure building the query context or dispatching
    // the side-effect must never fail the automation step (the message is
    // already persisted at this point).
    try {
      const ctx = await buildUserQueryContext(senderId);
      const handler = new MessagesSideEffectHandler(ctx);
      handler
        .onInsert({
          entityId: result.message.messageId,
          entityType: 'messages',
          operation: 'insert',
        })
        .catch((err) =>
          logger.error(
            '[REPLY_ON_MESSAGE] Message side-effect handler error',
            err,
          ),
        );
    } catch (err) {
      logger.error(
        '[REPLY_ON_MESSAGE] Failed to trigger message side-effects',
        err,
      );
    }

    return {
      messageId: result.message.messageId,
      conversationId: result.conversation.conversationId,
      channelId: result.conversation.channelId,
    };
  }
}

export const replyOnMessageStep = new ReplyOnMessageStep();
