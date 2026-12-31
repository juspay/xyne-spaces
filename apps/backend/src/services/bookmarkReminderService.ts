import Bull from 'bull';
import { processBookmarkReminderInWorkspace } from '@/bypassAcl/serviceLayerServices';
import { Prisma } from '@prisma/client';
import { BookmarkEntityType, NotificationType } from '@xyne/shared';
import { db } from '@/database/client';
import { MessagesACL } from '@/database/acl/tables/messages-acl';
import { notificationService } from '@/services/notificationService';
import { composeNotificationPreview } from '@/services/encryption/notificationPreview';
import { logger } from '@/utils/logger';
import { config } from '@/config/env';
import type { UnreadableString } from '@xyne/spec';

type ReminderStatus = 'PENDING' | 'SENT' | 'DISMISSED';

// The message text is not kept here: messages.content is an UnreadableString, so the reminder
// reads the message when it fires (messagePreviewOf). Older rows may still hold `messagePreview`.
interface ReminderNotificationContext {
  conversationId?: string | undefined;
  initialMessageId?: string | undefined;
  channelId?: string | undefined;
  channelName?: string | undefined;
  channelScopeType?: string | undefined;
  senderName?: string | undefined;
}

interface ReminderMetadata {
  enabled: boolean;
  remindAt: string;
  status?: ReminderStatus | undefined;
  context?: ReminderNotificationContext | undefined;
}

interface BookmarkMetadata {
  reminder?: ReminderMetadata | null;
  snoozeUntil?: unknown;
  [key: string]: unknown;
}

export interface BookmarkReminderJobData {
  userId: string;
  entityId: string;
  entityType: BookmarkEntityType;
  remindAt: string;
  workspaceId: string;
}

interface SyncBookmarkReminderParams {
  userId: string;
  entityId: string;
  entityType: BookmarkEntityType;
  metadata: unknown;
  workspaceId: string;
}

class BookmarkReminderService {
  private queue: Bull.Queue<BookmarkReminderJobData>;
  private isInitialized = false;

  constructor() {
    const redisConfig = {
      host: config.redis.host,
      port: config.redis.port,
      ...(config.redis.password && { password: config.redis.password }),
      ...(config.redis.tls && {
        tls: {
          rejectUnauthorized: false,
        },
      }),
    };

    this.queue = new Bull('bookmark-reminders', { redis: redisConfig });
  }

  async initialize(): Promise<void> {
    if (this.isInitialized) {
      return;
    }

    this.queue.process('bookmark-reminder', async job => {
      // The reminder's own workspace, as the user who set it.
      await processBookmarkReminderInWorkspace(job.data);
    });

    this.queue.on('failed', (job, err) => {
      logger.error('[BOOKMARK-REMINDER] Job failed', {
        jobId: job.id,
        // Named fields only: the job's data also carries its scope token.
        entityType: job.data?.entityType,
        entityId: job.data?.entityId,
        workspaceId: job.data?.workspaceId,
        error: err.message,
      });
    });

    this.queue.on('error', err => {
      logger.error('[BOOKMARK-REMINDER] Queue error', err);
    });

    this.isInitialized = true;
    logger.info('[BOOKMARK-REMINDER] Service initialized');
  }

  async shutdown(): Promise<void> {
    try {
      await this.queue.close();
      this.isInitialized = false;
      logger.info('[BOOKMARK-REMINDER] Service shutdown complete');
    } catch (error) {
      logger.error('[BOOKMARK-REMINDER] Shutdown failed', error);
    }
  }

  async syncBookmarkReminder(params: SyncBookmarkReminderParams): Promise<void> {
    if (!this.isInitialized) {
      logger.warn('[BOOKMARK-REMINDER] sync skipped: service not initialized', {
        entityId: params.entityId,
        entityType: params.entityType,
      });
      return;
    }

    const jobId = this.getJobId(params.userId, params.entityType, params.entityId);
    await this.removeJob(jobId);

    const activeReminder = this.getActiveReminderFromMetadata(params.metadata);
    if (!activeReminder || !this.isReminderSchedulable(activeReminder)) {
      return;
    }

    const remindAtTs = new Date(activeReminder.remindAt).getTime();
    if (!Number.isFinite(remindAtTs)) {
      return;
    }

    const delay = Math.max(0, remindAtTs - Date.now());
    await this.queue.add(
      'bookmark-reminder',
      {
        userId: params.userId,
        entityId: params.entityId,
        entityType: params.entityType,
        remindAt: activeReminder.remindAt,
        workspaceId: params.workspaceId,
      },
      {
        delay,
        jobId,
        removeOnComplete: true,
        removeOnFail: false,
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 5000,
        },
      },
    );
  }

  async cancelBookmarkReminder(params: {
    userId: string;
    entityId: string;
    entityType: BookmarkEntityType;
  }): Promise<void> {
    if (!this.isInitialized) {
      return;
    }

    const jobId = this.getJobId(params.userId, params.entityType, params.entityId);
    await this.removeJob(jobId);
  }

  async processReminderJob(data: BookmarkReminderJobData): Promise<void> {
    const { userId, entityId, entityType, remindAt, workspaceId } = data;

    const bookmark = await db.bookmark.findUnique({
      where: {
        userId_entityId_entityType: {
          userId,
          entityId,
          entityType,
        },
      },
      select: {
        id: true,
        userId: true,
        entityId: true,
        entityType: true,
        isDeleted: true,
        metadata: true,
      },
    });

    if (!bookmark || bookmark.isDeleted) {
      return;
    }

    const activeReminder = this.getActiveReminderFromMetadata(bookmark.metadata);
    if (!activeReminder || !this.isReminderSchedulable(activeReminder)) {
      return;
    }

    if (activeReminder.remindAt !== remindAt) {
      return;
    }

    const { title, message, actionUrl, metadata } = this.buildNotificationPayload({
      entityId,
      reminder: activeReminder,
      workspaceId,
    });
    const preview = entityType === BookmarkEntityType.MESSAGE ? await this.messagePreviewOf(entityId, userId, workspaceId) : undefined;

    await notificationService.createNotification(
      bookmark.userId,
      {
        type: NotificationType.CALL_UPDATED,
        title,
        message,
        relatedEntityType: 'bookmark',
        relatedEntityId: bookmark.entityId,
        actionUrl,
        metadata,
        workspaceId,
        ...(preview && { preview }),
      },
      { sendDesktop: true, sendMobile: true },
    );

    try {
      await this.markReminderAsSent(bookmark.id, bookmark.metadata);
    } catch (error) {
      logger.error('[BOOKMARK-REMINDER] Failed to mark reminder as SENT', {
        bookmarkId: bookmark.id,
        entityId,
        entityType,
        error: error,
      });
    }
  }

  /**
   * The bookmarked message as its notification shows it (composed, never read here); undefined when
   * gone, or when the user cannot open it. The job has workspace scope only, so the message ACL is
   * applied here.
   */
  private async messagePreviewOf(
    messageId: string,
    userId: string,
    workspaceId: string,
  ): Promise<UnreadableString | undefined> {
    const user = await db.user.findUnique({
      where: { id: userId },
      select: { role: true, workspaceId: true, leftAt: true },
    });
    if (!user || user.leftAt || user.workspaceId !== workspaceId) {
      return undefined;
    }
    const visible = await new MessagesACL({ userId, workspaceId, role: user.role }, db).getWhereClause();
    const message = await db.message.findFirst({
      where: { AND: [{ messageId }, visible] },
      select: { content: true, msgType: true, hasAttachment: true, isDeleted: true },
    });
    if (!message || message.isDeleted) {
      return undefined;
    }
    return composeNotificationPreview(message, workspaceId);
  }

  private async markReminderAsSent(bookmarkId: string, metadata: Prisma.JsonValue | null): Promise<void> {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
      return;
    }

    const nextMetadata = { ...(metadata as BookmarkMetadata) };
    const reminder = nextMetadata.reminder;

    if (!reminder || typeof reminder !== 'object') {
      return;
    }

    nextMetadata.reminder = {
      ...reminder,
      status: 'SENT',
    };

    delete nextMetadata.snoozeUntil;

    await db.bookmark.update({
      where: { id: bookmarkId },
      data: {
        metadata: nextMetadata as Prisma.InputJsonValue,
        updatedAt: new Date(),
      },
    });
  }

  private buildNotificationPayload({
    entityId,
    reminder,
    workspaceId,
  }: {
    entityId: string;
    reminder: ReminderMetadata;
    workspaceId: string;
  }): {
    title: string;
    message: string;
    actionUrl: string;
    metadata: Record<string, unknown>;
  } {
    const reminderContext = reminder.context;
    const senderName = reminderContext?.senderName || 'Unknown User';
    const channelName = reminderContext?.channelName || 'Unknown Channel';
    const channelScopeType = reminderContext?.channelScopeType;
    const channelId = reminderContext?.channelId;
    const conversationId = reminderContext?.conversationId;
    const initialMessageId = reminderContext?.initialMessageId;
    const isDirectMessageScope = channelScopeType === 'DM' || channelScopeType === 'GROUP_DM';

    const title = 'Reminder: Bookmarked Message';

    const hasContext = Boolean(channelId && conversationId);
    const message = hasContext
      ? isDirectMessageScope
        ? `From ${senderName} in Direct Message`
        : `From ${senderName} in #${channelName}`
      : 'From your bookmarks';

    const actionUrl = this.buildReminderActionUrl({
      entityId,
      channelId,
      conversationId,
      initialMessageId,
      workspaceId,
    });

    return {
      title,
      message,
      actionUrl,
      metadata: {
        messageId: entityId,
        ...(conversationId && { conversationId }),
        ...(channelId && { channelId }),
        ...(initialMessageId && { initialMessageId }),
        ...(reminderContext?.senderName && { senderName: reminderContext.senderName }),
        ...(reminderContext?.channelName && { channelTitle: reminderContext.channelName }),
        ...(channelScopeType && {
          messageType: isDirectMessageScope ? 'dm' : 'channel',
        }),
      },
    };
  }

  private buildReminderActionUrl({
    entityId,
    channelId,
    conversationId,
    initialMessageId,
    workspaceId,
  }: {
    entityId: string;
    channelId?: string | undefined;
    conversationId?: string | undefined;
    initialMessageId?: string | undefined;
    workspaceId: string;
  }): string {
    const basePath = `/${workspaceId}/chat/bookmarks`;
    if (!channelId || !conversationId) {
      return basePath;
    }

    const isThreadReply = Boolean(initialMessageId && initialMessageId !== entityId);
    if (isThreadReply) {
      return `${basePath}/${channelId}/${conversationId}#origin=${conversationId}&messageId=${entityId}`;
    }
    return `${basePath}/${channelId}#origin=${conversationId}&messageId=${entityId}`;
  }

  private getActiveReminderFromMetadata(metadata: unknown): ReminderMetadata | null {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
      return null;
    }

    const bookmarkMetadata = metadata as BookmarkMetadata;
    const reminderData = bookmarkMetadata.reminder;

    if (reminderData && reminderData.enabled === true && typeof reminderData.remindAt === 'string') {
      return reminderData;
    }

    if (typeof bookmarkMetadata.snoozeUntil === 'string' && bookmarkMetadata.snoozeUntil.length > 0) {
      return {
        enabled: true,
        remindAt: bookmarkMetadata.snoozeUntil,
        status: 'PENDING',
      };
    }

    return null;
  }

  private isReminderSchedulable(reminder: ReminderMetadata): boolean {
    if (!reminder.enabled || !reminder.remindAt) {
      return false;
    }
    if (reminder.status === 'SENT' || reminder.status === 'DISMISSED') {
      return false;
    }
    return true;
  }

  private async removeJob(jobId: string): Promise<void> {
    const existingJob = await this.queue.getJob(jobId);
    if (!existingJob) {
      return;
    }
    await existingJob.remove();
  }

  private getJobId(
    userId: string,
    entityType: BookmarkEntityType,
    entityId: string,
  ): string {
    return `bookmark-reminder:${userId}:${entityType}:${entityId}`;
  }
}

export const bookmarkReminderService = new BookmarkReminderService();
