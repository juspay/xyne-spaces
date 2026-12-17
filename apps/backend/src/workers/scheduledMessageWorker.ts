import Bull from 'bull';
import { MessageType, AuthProvider, UserStatus, UserType, OrgRole } from '@xyne/shared';
import { joinTextTemplate } from '@xyne/spec';
import { logger } from '@/utils/logger';
import { db } from '@/database/client';
import { asService } from '@/bypassAcl/base';
import { resolveWorkspaceIdFromModel } from '@/bypassAcl/tenantUtils';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import { conversationService } from '@/services/conversationService';
import { MessagesSideEffectHandler } from '@/zero/side-effects/tables/messages-handler';
import {
  scheduledMessageQueue,
  type ScheduledMessageJobData,
} from '@/queues/scheduledMessageQueue';

class ScheduledMessageWorker {
  private isInitialized = false;

  async start(): Promise<void> {
    if (this.isInitialized) return;

    await scheduledMessageQueue.initialize();

    const queue = scheduledMessageQueue.getQueue();

    queue.process('send-scheduled-message', async (job: Bull.Job<ScheduledMessageJobData>) => {
      // Runs in the scheduled message's own workspace. A row that is gone is skipped, as before.
      const workspaceId = await resolveWorkspaceIdFromModel(db, 'scheduledMessage', { id: job.data.messageId }).catch(() => null);
      if (!workspaceId) {
        logger.info(`[SCHEDULED-MESSAGE-WORKER] Message ${job.data.messageId} not found — skipping`);
        return;
      }
      return asService(
        ['ScheduledMessage', 'Message', 'User', 'OrgMember', 'Channel'],
        'scheduled message worker: send one scheduled message in its own workspace',
        'scheduled-message-worker',
        workspaceId,
        async () => await this.processJob(job),
      );
    });

    queue.on('failed', (job, err) => {
      logger.error(
        `[SCHEDULED-MESSAGE-WORKER] Job ${job.id} failed — message ${job.data.messageId}:`,
        err,
      );
    });

    this.isInitialized = true;
    logger.info('[SCHEDULED-MESSAGE-WORKER] Started, ready to process jobs');
  }

  private async processJob(job: Bull.Job<ScheduledMessageJobData>): Promise<void> {
    const { messageId } = job.data;
    logger.info(`[SCHEDULED-MESSAGE-WORKER] Processing job ${job.id} — message ${messageId}`);

    // Guard: re-read isActive in case the message was deactivated/deleted
    // after the job was scheduled (handles soft-disable race condition)
    const scheduledMessage = await db.scheduledMessage.findUnique({
      where: { id: messageId },
    });
    if (!scheduledMessage || !scheduledMessage.isActive) {
      logger.info(
        `[SCHEDULED-MESSAGE-WORKER] Message ${messageId} inactive or not found — skipping`,
      );
      return;
    }

    logger.info(`[SCHEDULED-MESSAGE-WORKER] Message found: ${scheduledMessage.id}`);

    const channelId = scheduledMessage.channelId;
    const channelWorkspaceId = scheduledMessage.workspaceId;
    if (job.data.channelId !== channelId) {
      logger.warn(
        `[SCHEDULED-MESSAGE-WORKER] Job channel ${job.data.channelId} differs from row channel ${channelId} — using the row`,
      );
    }

    // Get or create the scheduler bot user

    const botEmail = 'scheduler-bot@bot.xyne.ai';
    let botUser = await db.user.findFirst({ where: { email: botEmail, workspaceId: channelWorkspaceId } });

    if (!botUser) {
      logger.info(`[SCHEDULED-MESSAGE-WORKER] Creating scheduler bot user: ${botEmail}`);

      // Get workspace to find orgId
      const workspace = await db.workspace.findUnique({
        where: { id: channelWorkspaceId },
        select: { orgId: true },
      });

      // Ensure bot has an orgMember
      let orgMember = await db.orgMember.findUnique({
        where: { email: botEmail },
        select: { memberId: true },
      });

      if (!orgMember && workspace?.orgId) {
        orgMember = await db.orgMember.create({
          data: {
            email: botEmail,
            orgId: workspace.orgId,
            role: OrgRole.MEMBER,
          },
          select: { memberId: true },
        });
        logger.info(`[SCHEDULED-MESSAGE-WORKER] Created orgMember for bot: ${botEmail}`);
      }

      botUser = await db.user.create({
        data: {
          name: 'Scheduler Bot',
          email: botEmail,
          authProvider: AuthProvider.API_KEY,
          providerUserId: 'bot_scheduler-bot',
          status: UserStatus.ACTIVE,
          userType: UserType.BOT,
          workspace: { connect: { id: channelWorkspaceId } },
          ...(orgMember && { orgMember: { connect: { memberId: orgMember.memberId } } }),
          metadata: {
            botId: 'scheduler-bot',
            description: 'Posts scheduled messages to channels',
          },
        },
      });
    }

    // Format the message with HTML (title + content)
    // messageContent already contains rich text HTML from InputBox. Both are sealed, so the
    // message is composed.
    const composed = await composeSafe(
      {
        template: joinTextTemplate,
        inputs: {
          parts: [
            '<p><strong>📅 ',
            { sealed: scheduledMessage.title, steps: ['escapeHtml'] },
            '</strong></p>',
            { sealed: scheduledMessage.messageContent },
          ],
        },
      },
      { workspaceId: channelWorkspaceId },
    );
    if (composed.unchanged) throw new Error('scheduled message: compose returned unchanged without a current value');
    const formattedMessage = composed.value;

    // Create a new conversation with the scheduled message
    const result = await conversationService.createConversationWithMessage({
      channelId,
      userId: botUser.id,
      content: formattedMessage,
      msgType: MessageType.BOT,
      isBot: true,
      emitsMessageReceivedViaSideEffects: true,
    });

    try {
      const handler = new MessagesSideEffectHandler({ userID: botUser.id, workspaceId: channelWorkspaceId, role: '', orgRole: '', memberId: '' });
      await handler.onInsert({
        entityId: result.message.messageId,
        entityType: 'messages',
        operation: 'insert',
      });
    } catch (err) {
      logger.error('[SCHEDULED-MESSAGE-WORKER] Side-effect handler error (non-fatal):', err);
    }

    logger.info(
      `[SCHEDULED-MESSAGE-WORKER] Successfully posted message ${messageId} to channel ${channelId}, conversationId: ${result.conversation.conversationId}`,
    );
  }

  async shutdown(): Promise<void> {
    await scheduledMessageQueue.close();
    this.isInitialized = false;
    logger.info('[SCHEDULED-MESSAGE-WORKER] Shut down');
  }
}

export const scheduledMessageWorker = new ScheduledMessageWorker();
