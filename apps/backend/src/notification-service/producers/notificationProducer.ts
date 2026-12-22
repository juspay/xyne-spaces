import type { UnreadableString } from '@xyne/spec';
import { NotificationEvent, MobilePushJobData, MobilePushPayload, DeliveryChannel } from '../types';
import { NotificationStatus } from '@xyne/shared';
import { notificationWorker } from '../consumers/notificationWorker';
import { notificationRedisService } from '../config/redis';
import { redisService } from '@/services/redisService';
import { logger } from '@/utils/logger';
import { currentWorkspaceId } from '@/database/tenant/context';
import { repositories } from '@/database/repositories';
import { v4 as uuidv4 } from 'uuid';

type WorkspaceContext = { workspaceId: string; workspaceName: string; orgMemberId: string };

const WORKSPACE_CONTEXT_TTL_MS = 30_000;
const WORKSPACE_CONTEXT_CACHE_MAX = 5_000;

export class NotificationProducer {
  private logger = logger.child({ module: 'NotificationProducer' });

  /** Users' workspace contexts as last read from their rows, kept in this process for a short while. */
  private workspaceContexts = new Map<string, { ctx: WorkspaceContext; expiresAt: number }>();

  constructor() {}

  /** The user's workspace, its name and their org member id, from the user row. */
  private async workspaceContextOf(userId: string): Promise<WorkspaceContext | null> {
    const now = Date.now();
    const cached = this.workspaceContexts.get(userId);
    if (cached && cached.expiresAt > now) return cached.ctx;
    this.workspaceContexts.delete(userId);

    const user = await repositories.users.findByIdWithWorkspace(userId);
    if (!user?.orgMemberId || !user?.workspaceId) return null;
    const ctx: WorkspaceContext = {
      workspaceId: user.workspaceId,
      workspaceName: user.workspace?.name ?? '',
      orgMemberId: user.orgMemberId,
    };
    if (this.workspaceContexts.size >= WORKSPACE_CONTEXT_CACHE_MAX) this.workspaceContexts.clear();
    this.workspaceContexts.set(userId, { ctx, expiresAt: now + WORKSPACE_CONTEXT_TTL_MS });
    return ctx;
  }

  async initialize(): Promise<void> {
    try {
      await notificationRedisService.connect();
      this.logger.info('Notification producer initialized');
    } catch (error) {
      this.logger.error('Failed to initialize notification producer', { error });
      throw error;
    }
  }

  async sendNotification(
    userId: string,
    type: string,
    title: string,
    message: string,
    data?: Record<string, any>,
    actionUrl?: string,
    /** The text of the message the notification is about, sealed; each device gets it encrypted for its own client. */
    preview?: UnreadableString,
  ): Promise<string> {
    try {
      const eventId = uuidv4();

      // workspace context — clients always render workspace at the top.
      let workspaceId = typeof data?.workspaceId === 'string' ? data.workspaceId : undefined;
      let workspaceName: string | undefined;
      let orgMemberId: string | undefined;
      try {
        const ctx = await this.workspaceContextOf(userId);
        workspaceId ??= ctx?.workspaceId;
        if (workspaceId === ctx?.workspaceId) {
          workspaceName = ctx?.workspaceName;
        }
        orgMemberId = ctx?.orgMemberId;
      } catch (lookupError) {
        this.logger.error('Failed to resolve workspace context for notification', { userId, error: lookupError });
      }

      const event: NotificationEvent = {
        id: eventId,
        userId,
        type,
        title,
        message,
        actionUrl,
        data,
        createdAt: new Date(),
        ...(workspaceId && { workspaceId }),
        ...(workspaceName && { workspaceName }),
      };

      if (orgMemberId) {
        try {
          await redisService.publishOrgMemberEvent(orgMemberId, {
            type: 'notification_received',
            orgMemberId,
            data: {
              ...event,
              sourceUserId: userId,
              ...(preview && { preview }),
            },
            timestamp: new Date(),
          });
        } catch (broadcastError) {
          this.logger.error('Failed org-member notification broadcast', { userId, orgMemberId, error: broadcastError });
          throw broadcastError;
        }
      } else {
        this.logger.warn('Notification realtime broadcast skipped: orgMemberId not resolved', { userId, eventId });
      }

      this.logger.info('Notification broadcasted via Redis', {
        eventId: event.id,
        userId,
        orgMemberId,
        type,
      });

      return event.id;
    } catch (error) {
      this.logger.error('Failed to send notification', { userId, error });
      throw error;
    }
  }

  async acknowledgeNotification(eventId: string, userId: string): Promise<boolean> {
    try {
      const notificationId = eventId;
      const updated = await repositories.notifications.updateStatusForUser(
        notificationId,
        userId,
        NotificationStatus.DELIVERED
      );
      if (updated === 0) {
        this.logger.warn('Acknowledgement for a notification the user does not own', { notificationId, userId });
        return false;
      }

      this.logger.info('Notification acknowledged', { notificationId, userId });
      return true;
    } catch (error) {
      this.logger.error('Failed to acknowledge notification', { eventId, error });
      return false;
    }
  }

  async queueMobilePush(
    userId: string,
    session: { id: string; token: string; voipToken?: string; platform: string; appVersion?: string; workspaceLogin?: MobilePushJobData['workspaceLogin'] },
    payload: MobilePushPayload
  ): Promise<void> {
    try {
      // The job carries its workspace when a context has one, so delivery reads the recipient
      // inside that workspace instead of across all of them.
      const workspaceId = currentWorkspaceId();
      const jobData: MobilePushJobData = {
        channel: DeliveryChannel.MOBILE_PUSH,
        userId,
        sessionId: session.id,
        platform: session.platform,
        appVersion: session.appVersion,
        payload,
        ...(workspaceId ? { workspaceId } : {}),
        ...(session.workspaceLogin ? { workspaceLogin: session.workspaceLogin } : {}),
      };

      if (payload.type === 'INCOMING_CALL') {
        await notificationWorker.addIncomingCallJob(jobData);
        this.logger.info('Queued incoming call push (High Priority)', {
          userId,
        });
      } else {
        await notificationWorker.addMobilePushJob(jobData);
        this.logger.info('Queued mobile push', {
          userId,
        });
      }
    } catch (error) {
      this.logger.error('Failed to queue mobile push', { userId, error });
      // Don't throw - just log
    }
  }

  async getStats(): Promise<any> {
    try {
      return await notificationWorker.getQueueStats();
    } catch (error) {
      this.logger.error('Failed to get notification stats:', error);
      return null;
    }
  }

  async shutdown(): Promise<void> {
    try {
      await notificationWorker.shutdown();
      await notificationRedisService.disconnect();
      this.logger.info('Notification producer shutdown completed');
    } catch (error) {
      this.logger.error('Error during notification producer shutdown:', error);
    }
  }
}
