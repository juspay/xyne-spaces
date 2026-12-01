import { logger } from '@/utils/logger';
import { getWorkspaceNotificationCountsQuery } from '@/bypassAcl/notificationServices';
import { repositories } from '@/database/repositories';
import { websocketService } from './websocketService';
import { notificationService as realTimeNotificationService } from '@/notification-service';
import { fcmPushService, type MobilePushRegistration } from './fcmService';
import { getNotificationJobsExpected } from '@/services/otel';
import { DatabaseClient } from '@/database/client';
import { resolveSdlcNavTarget } from '@/sdlc/sdlcNavTarget';
import { resolveWorkspaceIdFromModel } from '@/database/tenant/workspace-utils';
import * as notificationFilterService from './notificationFilterService';
import type { PrefetchedFilterData } from './notificationFilterService';
import { ENCRYPTED_PREVIEW_PLACEHOLDER, encryptNotificationPreviews, notificationBody, notificationEncryptionEnabled, type NotificationPreviewSource } from './encryption/notificationPreviews';
import { buildInitialMessageMd,
  isDeskChannelType,
  type InitialMessageSummary,
  ChannelScopeType,
  NotificationDeliveryMethod,
  NotificationType, ActivityClassification, TicketStatusV2 } from '@xyne/shared';
import { activityService } from '@/services/activity/activityService';
import { config as appConfig } from '@/config/env';

const prisma = DatabaseClient.getInstance();

function buildTicketActionUrl(
  ticket: {
    workspaceId: string;
    channelId: string | null;
    conversationId: string | null;
    xyneId: string | null;
    channel?: { type: string | null } | null;
  },
  ticketId: string,
): string {
  if (!ticket.channelId) return `/${ticket.workspaceId}/support`;

  if (isDeskChannelType(ticket.channel?.type) || !ticket.conversationId) {
    return ticket.xyneId
      ? `/${ticket.workspaceId}/support/${ticket.channelId}/${ticket.xyneId}`
      : `/${ticket.workspaceId}/support/${ticket.channelId}`;
  }

  return `/${ticket.workspaceId}/chat/dir/${ticket.channelId}?tab=tickets&ticketId=${ticketId}&conversationId=${ticket.conversationId}`;
}

/**
 * Fetches conversation data for embedding in notification payloads.
 * Builds initial_message_md inline since MessageMetadataService hasn't run yet.
 * This allows the client to cache the conversation on notification receipt,
 * eliminating the loader when navigating to the channel.
 */
async function fetchConversationForNotification(conversationId: string) {
  // With encryption on, initial_message_md is not built here: the first message row is returned
  // instead, and the encryption service builds and encrypts the md per device.
  const encrypted = notificationEncryptionEnabled();
  try {
    const conversation = await prisma.conversation.findUnique({
      where: { conversationId },
    });
    if (!conversation) return { conversation: undefined, initialMessage: undefined };

    // Build initial_message_md from the message since MessageMetadataService
    // hasn't run yet at notification time
    let initialMessageMd: string | null = null;
    let initialMessage: Record<string, unknown> | undefined;
    if (conversation.initialMessageId) {
      const message = await prisma.message.findUnique({
        where: { messageId: conversation.initialMessageId },
      });
      if (message) {
        const row = {
          ...message,
          msgType: message.msgType as InitialMessageSummary['msgType'],
          createdAt: message.createdAt.getTime(),
        };
        if (encrypted) initialMessage = row;
        else initialMessageMd = buildInitialMessageMd(row);
      }
    }

    // Fetch attachments via initialMessageId → message_attachments.entityId
    // (matches Zero schema relationship: conversations.initialMessageId → message_attachments.entityId)
    const attachments = conversation.initialMessageId
      ? await prisma.messageAttachment.findMany({
          where: { entityId: conversation.initialMessageId },
        })
      : [];

    const payload = {
      conversationId: conversation.conversationId,
      channelId: conversation.channelId,
      createdBy: conversation.createdBy,
      initialMessageId: conversation.initialMessageId,
      parentMessageId: conversation.parentMessageId,
      lastActivityAt: conversation.lastActivityAt.getTime(),
      replyCount: conversation.replyCount,
      pinned: conversation.pinned,
      ticketId: conversation.ticketId,
      callId: conversation.callId,
      createdAt: conversation.createdAt.getTime(),
      initial_message_md: initialMessageMd,
      initialMessageAttachments: attachments.map(a => ({
        id: a.id,
        entityId: a.entityId,
        entityType: a.entityType,
        originalFilename: a.originalFilename,
        url: a.url,
        size: a.size,
        mimetype: a.mimetype,
        createdAt: a.createdAt.getTime(),
      })),
      initialMessageNudgeCounts: [],
    };
    return { conversation: payload, initialMessage };
  } catch (error) {
    logger.warn('[NOTIFICATION] Failed to fetch conversation for notification payload', { conversationId, error });
    return { conversation: undefined, initialMessage: undefined };
  }
}

interface BrowserSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string;
}

export interface NotificationData {
  title: string;
  message: string;
  type: NotificationType;
  relatedEntityType?: string;
  relatedEntityId?: string;
  actionUrl?: string;
  metadata?: any;
  imageUrl?: string;
  /**
   * Workspace the notification belongs to. Optional at the call sites; when
   * omitted, createSessionNotification derives it from the recipient's
   * (workspace-scoped) User row. Callers that already know the event's workspace
   * should pass it to avoid the extra lookup.
   */
  workspaceId?: string;
}

const buildReleaseStatusPushMessage = (
  status: TicketStatusV2,
  releaseXyneId: string,
  devXyneId: string,
): string => {
  switch (status) {
    case TicketStatusV2.STARTED:
      return `\u{1F4E6} ${devXyneId} picked up in release ${releaseXyneId} — deployment is in progress.`;
    case TicketStatusV2.COMPLETED:
      return `\u{1F680} ${devXyneId} released in ${releaseXyneId} — now live in the app.`;
    case TicketStatusV2.CANCELLED:
      return `\u{1F6AB} Release ${releaseXyneId} carrying ${devXyneId} was cancelled.`;
    case TicketStatusV2.PAUSED:
      return `\u23F8\uFE0F Release ${releaseXyneId} carrying ${devXyneId} is on hold.`;
    case TicketStatusV2.TODO:
      return `\u21A9\uFE0F Release ${releaseXyneId} carrying ${devXyneId} moved to planning.`;
  }
};

interface NotificationOptions {
  page?: number;
  limit?: number;
  status?: string;
}

interface UserPreferences {
  [key: string]: {
    browserEnabled: boolean;
    emailEnabled: boolean;
    slackEnabled: boolean;
  };
}

class NotificationService {
  /**
   * Helper to create a granular notification entry for a specific session (Mobile or Web)
   */
  async createSessionNotification(
    userId: string,
    data: NotificationData,
    deliveryMethod: NotificationDeliveryMethod = NotificationDeliveryMethod.BROWSER
  ) {
    // Prefer a caller-provided workspace (the event's workspace); otherwise derive
    // it from the recipient's own workspace-scoped User row. resolveWorkspaceIdFromModel
    // resolves under a system context, so it is safe even for cross-workspace recipients.
    const workspaceId =
      data.workspaceId ?? (await resolveWorkspaceIdFromModel(prisma, 'user', { id: userId }));
    return await repositories.notifications.create({
      workspaceId,
      userId,
      type: data.type,
      relatedEntityType: data.relatedEntityType,
      relatedEntityId: data.relatedEntityId,
      actionUrl: data.actionUrl,
      metadata: data.metadata,
      deliveryMethods: [deliveryMethod],
    });
  }

  async saveSubscription(userId: string, subscription: BrowserSubscription): Promise<void> {
    try {
      await repositories.browserNotificationSubscriptions.upsertSubscription({
        userId,
        endpoint: subscription.endpoint,
        p256dh: subscription.p256dh,
        auth: subscription.auth,
        userAgent: subscription.userAgent,
      });

      logger.info(`Saved notification subscription for user ${userId}`);
    } catch (error) {
      logger.error('Failed to save notification subscription:', error);
      throw error;
    }
  }

  async removeSubscription(userId: string, endpoint: string): Promise<void> {
    try {
      await repositories.browserNotificationSubscriptions.deactivateByEndpoint(endpoint);

      logger.info(`Removed notification subscription for user ${userId}`);
    } catch (error) {
      logger.error('Failed to remove notification subscription:', error);
      throw error;
    }
  }

  async registerMobilePushToken(
    userId: string,
    registration: MobilePushRegistration,
  ): Promise<void> {
    try {
      await fcmPushService.registerToken(userId, registration);
      logger.info(`Registered mobile push token for user ${userId}`, {
        deviceId: registration.deviceId ?? null,
        platform: registration.platform ?? 'unknown',
      });
    } catch (error) {
      logger.error('Failed to register mobile push token:', error);
      throw error;
    }
  }

  async unregisterMobilePushToken(
    userId: string,
    sessionId?: string,
    device?: { orgMemberId?: string; deviceKey?: string }
  ): Promise<void> {
    try {
      if (device?.orgMemberId && device.deviceKey) {
        await fcmPushService.clearDevicePushToken(device.orgMemberId, device.deviceKey);
      }
      if (sessionId) {
        await fcmPushService.clearSessionPushToken(sessionId);
      } else {
        await fcmPushService.unregisterUserTokens(userId);
      }
      logger.info('Unregistered mobile push token', {
        userId,
        scope: sessionId ? 'single_session' : 'all_sessions',
      });
    } catch (error) {
      logger.error('Failed to unregister mobile push token:', error);
      throw error;
    }
  }

  isMobilePushEnabled(): boolean {
    return fcmPushService.isSendEnabled();
  }

  /**
   * Unified notification delivery method for both desktop (WebSocket) and mobile (FCM) channels.
   *
   * By default, sends to both channels. Pass `options.sendDesktop = false` or
   * `options.sendMobile = false` to restrict delivery to a single channel.
   *
   * Callers that use `notificationFilterService` to split recipients into `desktopUsers` and
   * `mobileUsers` should call this method twice:
   *   - `createNotification(userId, data, { sendDesktop: true, sendMobile: false })` for desktopUsers
   *   - `createNotification(userId, data, { sendDesktop: false, sendMobile: true })` for mobileUsers
   *
   * Callers that do not use the pause filter (calls, canvas, tickets, etc.) should omit
   * the options parameter so that both channels are used by default.
   *
   * Returns delivery status indicating whether the notification was successfully delivered
   * via the app (WebSocket or mobile push). This is used to skip redundant Slack notifications.
   *
   * Note: The desktop delivery check is a probabilistic heuristic — it verifies active WebSocket
   * connections AFTER sending, which narrows but does not eliminate the race window. A user could
   * disconnect between send and check, or WebSocket "send" only confirms server push, not client
   * receipt. This is acceptable for reducing duplicate notifications but is not deterministic.
   */
  /** No builder knows the SDLC routes, so the target is resolved once in the funnel they share. */
  private async withSdlcTarget(data: NotificationData): Promise<NotificationData> {
    // Builders put objects in metadata too, so every id is read as one or dropped.
    const meta: Record<string, unknown> =
      data.metadata && typeof data.metadata === 'object' ? data.metadata : {};
    const id = (key: string): string | undefined =>
      typeof meta[key] === 'string' ? (meta[key] as string) : undefined;
    try {
      const target = await resolveSdlcNavTarget({
        channelId: id('channelId'),
        canvasId: id('canvasId'),
        ticketId: id('ticketId'),
        conversationId: id('conversationId'),
        messageId: id('messageId'),
        blockId: id('blockId'),
        commentThreadId: id('commentThreadId'),
      });
      if (!target) return data;
      // actionUrl is left alone: mobile and web push have no SDLC routes, so they keep
      // the builder's chat path. Clients that can render a hub read sdlcTarget instead.
      return { ...data, metadata: { ...meta, sdlcTarget: target } };
    } catch (error) {
      logger.error('[NOTIFICATION-SERVICE] SDLC routing failed', { error });
      return data;
    }
  }

  async createNotification(
    userId: string,
    data: NotificationData,
    {
      sendDesktop,
      sendMobile,
      isSilent,
      previews,
      initialMessageMd,
    }: {
      sendDesktop: boolean;
      sendMobile: boolean;
      isSilent?: boolean;
      /** This user's preview ciphertext by session id (encrypted notification previews). */
      previews?: Record<string, string>;
      /** This user's conversation `initial_message_md` ciphertext by session id. */
      initialMessageMd?: Record<string, string>;
    } = { sendDesktop: true, sendMobile: true, isSilent: false }
  ): Promise<{ deliveredViaApp: boolean }> {
    let deliveredViaApp = false;

    try {
      data = await this.withSdlcTarget(data);
      logger.info(`[NOTIFICATION-SERVICE] createNotification called`, {
        userId,
        notificationType: data.type,
        relatedEntityType: data.relatedEntityType,
        relatedEntityId: data.relatedEntityId,
        actionUrl: data.actionUrl,
        options: { sendDesktop, sendMobile }
      });

      // ─── MOBILE NOTIFICATIONS ───────────────────────────────────────────────
      if (sendMobile) {
        const hasActiveTokens = await fcmPushService.hasActiveTokens(userId);

        if (hasActiveTokens) {
          logger.info(`[NOTIFICATION-SERVICE] MOBILE SENT: User ${userId} | Type: ${data.type}`);

          try {
            const sessions = await fcmPushService.getActiveSessionsWithTokens(userId);

            // Resolve the tenant ONCE — see createFCMNotification.
            const sessionData: NotificationData = {
              ...data,
              workspaceId: data.workspaceId ?? (await resolveWorkspaceIdFromModel(prisma, 'user', { id: userId })),
            };

            for (const session of sessions) {
              const deliveryMethod = session.platform === 'ios'
                ? NotificationDeliveryMethod.IOS
                : NotificationDeliveryMethod.ANDROID;

              if(!isSilent){
                const sessionNotification = await this.createSessionNotification(
                  userId,
                  sessionData,
                  deliveryMethod
                );
                const mobilePayload = {
                  type: data.type,
                  title: data.title,
                  message: notificationBody(data.message, previews),
                  notificationId: sessionNotification.id,
                  actionUrl: data.actionUrl,
                  relatedEntityType: data.relatedEntityType,
                  relatedEntityId: data.relatedEntityId,
                  metadata: data.metadata,
                  ...(previews?.[session.id] && { messageEnc: previews[session.id] }),
                };
                await realTimeNotificationService.queueMobilePush(userId, session, mobilePayload);
              } else {
                await realTimeNotificationService.queueMobilePush(userId, session, {
                  type: data.type,
                  title: data.title,
                  message: notificationBody(data.message, previews),
                  relatedEntityId: data.relatedEntityId,
                  metadata: data.metadata,
                  ...(previews?.[session.id] && { messageEnc: previews[session.id] }),
                });
              }
            }
            logger.info(`[NOTIFICATION-SERVICE] MOBILE QUEUED: ${sessions.length} sessions for user ${userId}`);

            deliveredViaApp = true;
            logger.info(`[NOTIFICATION-SERVICE] Mobile delivery tracked for user ${userId}, type: ${data.type}`);
          } catch (error) {
            logger.error(`[NOTIFICATION-SERVICE] MOBILE FAILED: User ${userId}`, { error });
          }
        } else {
          logger.info(`[NOTIFICATION-SERVICE] MOBILE SKIPPED (no tokens): User ${userId} | Type: ${data.type}`);
        }
      } else {
        logger.info(`[NOTIFICATION-SERVICE] MOBILE SKIPPED (sendMobile=false): User ${userId} | Type: ${data.type}`);
      }

      // ─── DESKTOP NOTIFICATIONS ───────────────────────────────────────────────
      if (sendDesktop) {
        logger.info(`[NOTIFICATION-SERVICE] DESKTOP SENT: User ${userId} | Type: ${data.type}`);

        await realTimeNotificationService.sendNotification(
          userId,
          data.type,
          data.title,
          (data.metadata?.scopeType !== ChannelScopeType.DM && data.metadata?.senderName)
            ? `${data.metadata.senderName}: ${notificationBody(data.message, previews)}`
            : notificationBody(data.message, previews),
          {
            ...data.metadata,
            relatedEntityType: data.relatedEntityType,
            relatedEntityId: data.relatedEntityId,
            ...(previews && { previews }),
            ...(initialMessageMd && { initialMessageMd }),
          },
          data.actionUrl
        );

        // Probabilistic heuristic: check active connections AFTER sending.
        // This narrows the race window vs checking before, but does not guarantee
        // the client received the message — only that the server pushed it and
        // the user had active WebSocket connections at check time.
        const hasActiveConnections = await websocketService.isUserOnline(userId);
        if (hasActiveConnections) {
          deliveredViaApp = true;
          logger.info(`[NOTIFICATION-SERVICE] Spaces delivery detected for user ${userId}, type: ${data.type}`);
        }
      } else {
        logger.info(`[NOTIFICATION-SERVICE] DESKTOP SKIPPED (sendDesktop=false): User ${userId} | Type: ${data.type}`);
      }
    } catch (error) {
      logger.error('[NOTIFICATION-SERVICE] FAILED to create notification:', { userId, type: data.type, error });
      throw error;
    }

    return { deliveredViaApp };
  }

  async createChannelMessageNotifications(
    userIds: string[],
    messageId: string,
    conversationId: string,
    channelId: string,
    channelName: string,
    senderId: string,
    senderName: string,
    cleanContent: string,
    workspaceId: string,
    senderPicture: string = '',
    prefetchedData?: PrefetchedFilterData,
    previewSource?: NotificationPreviewSource,
  ): Promise<{ deliveredUserIds: string[] }> {
    const recipientIds = userIds.filter(id => id !== senderId);

    if (recipientIds.length === 0) {
      return { deliveredUserIds: [] };
    }

    getNotificationJobsExpected().add(recipientIds.length, {
      platform: 'desktop',
      message_type: 'channel',
    });

    const { desktopUsers, mobileUsers } = await notificationFilterService.filterUsers(
      recipientIds,
      channelId,
      false,
      'channel_message',
      { notificationType: NotificationType.CHANNEL_MESSAGE },
      prefetchedData,
    );

    logger.info(`[Notification] Filtered channel message recipients`, {
      original: recipientIds.length,
      desktopUsers: desktopUsers.length,
      mobileUsers: mobileUsers.length,
      channelId,
    });

    const { conversation: conversationData, initialMessage } = await fetchConversationForNotification(conversationId);

    const notificationData = {
      title: `New message in #${channelName}`,
      message: `${cleanContent.substring(0, 100)}${cleanContent.length > 100 ? '...' : ''}`,
      type: NotificationType.CHANNEL_MESSAGE,
      relatedEntityType: 'message' as const,
      relatedEntityId: messageId,
      actionUrl: `/${workspaceId}/chat/dir/${channelId}#origin=${conversationId}&messageId=${messageId}`,
      metadata: {
        channelId,
        conversationId,
        messageId,
        senderId,
        senderName,
        senderPicture,
        channelTitle: channelName,
        messageType: 'channel_message',
        conversation: conversationData,
      },
    };

    // Each device's preview, encrypted to its transit key (empty when notification encryption is off).
    const previews = await encryptNotificationPreviews(previewSource, [...desktopUsers, ...mobileUsers], initialMessage);

    getNotificationJobsExpected().add(desktopUsers.length, {
      platform: 'desktop',
      message_type: 'channel',
    });
    const desktopResults = await Promise.allSettled(
      desktopUsers.map(async userId => {
        const result = await this.createNotification(userId, notificationData, {
          sendDesktop: true,
          sendMobile: false,
          ...previews.get(userId),
        });
        return { userId, deliveredViaApp: result.deliveredViaApp };
      }),
    );

    getNotificationJobsExpected().add(mobileUsers.length, {
      platform: 'mobile',
      message_type: 'channel',
    });
    const mobileResults = await Promise.allSettled(
      mobileUsers.map(async userId => {
        const result = await this.createNotification(userId, notificationData, {
          sendDesktop: false,
          sendMobile: true,
          previews: previews.get(userId)?.previews,
        });
        return { userId, deliveredViaApp: result.deliveredViaApp };
      }),
    );

    void this.sendOwnMessagePrefetchToMobile(senderId, notificationData);

    const deliveredUserIds = [
      ...desktopResults
        .filter((r): r is PromiseFulfilledResult<{ userId: string; deliveredViaApp: boolean }> => r.status === 'fulfilled')
        .filter(r => r.value.deliveredViaApp)
        .map(r => r.value.userId),
      ...mobileResults
        .filter((r): r is PromiseFulfilledResult<{ userId: string; deliveredViaApp: boolean }> => r.status === 'fulfilled')
        .filter(r => r.value.deliveredViaApp)
        .map(r => r.value.userId),
    ];

    return { deliveredUserIds: [...new Set(deliveredUserIds)] };
  }

  async createMentionNotifications(
    userIds: string[],
    messageId: string,
    conversationId: string,
    channelId: string,
    channelName: string,
    senderId: string,
    senderName: string,
    cleanContent: string,
    workspaceId: string,
    mentionType?: string,
    isDMChannel: boolean = false,
    isThreadMessage: boolean = false,
    senderPicture: string = '',
    prefetchedData?: PrefetchedFilterData,
    isGroupDM: boolean = false,
    previewSource?: NotificationPreviewSource,
  ): Promise<{ deliveredUserIds: string[] }> {
    const title = mentionType
      ? `${mentionType} in #${channelName}`
      : `You were mentioned in #${channelName}`;

    const recipientIds = userIds.filter(id => id !== senderId);

    getNotificationJobsExpected().add(recipientIds.length, { platform: 'desktop', message_type: 'channel' });
    // Filter users based on device preferences, pause settings and notification level.
    // For DM channels, only device filter is applied (skips notification level checks).
    // context='thread_mention': passes for ALL, MENTIONS_ONLY, and UI Default (THREADS_ONLY) — a direct
    //   @mention inside a thread is relevant to both mention and thread-reply subscribers.
    // context='mention': passes for ALL, MENTIONS_ONLY, and UI Default (THREADS_ONLY).
    const notificationContext = isThreadMessage && !isDMChannel ? 'thread_mention' : 'mention';
    const { desktopUsers, mobileUsers } = await notificationFilterService.filterUsers(
      recipientIds,
      channelId,
      isDMChannel,
      notificationContext,
      {
        notificationType: NotificationType.MENTION,
        mentionType: (mentionType === '@channel' || mentionType === '@here') ? mentionType : undefined,
      },
      prefetchedData,
      isGroupDM,
    );

    logger.info(`[Notification] Filtered mention recipients`, {
      original: recipientIds.length,
      desktopUsers: desktopUsers.length,
      mobileUsers: mobileUsers.length,
      channelId,
      mentionType,
      notificationContext,
    });

    const mentionRouteBase = `/${workspaceId}/chat/${isDMChannel || isGroupDM ? 'dm' : 'dir'}/${channelId}`;
    const mentionActionUrl = isThreadMessage
      ? `${mentionRouteBase}/${conversationId}#origin=${conversationId}&messageId=${messageId}`
      : `${mentionRouteBase}#origin=${conversationId}&messageId=${messageId}`;

    const { conversation: conversationData, initialMessage } = await fetchConversationForNotification(conversationId);

    const notificationData = {
      title,
      message: `${cleanContent.substring(0, 100)}${cleanContent.length > 100 ? '...' : ''}`,
      type: NotificationType.MENTION,
      relatedEntityType: 'message' as const,
      relatedEntityId: messageId,
      actionUrl: mentionActionUrl,
      metadata: {
        channelId,
        conversationId,
        messageId,
        senderId,
        senderName,
        senderPicture,
        channelTitle: channelName,
        mentionType,
        conversation: conversationData,
      },
    };

    // Each device's preview, encrypted to its transit key (empty when notification encryption is off).
    const previews = await encryptNotificationPreviews(previewSource, [...desktopUsers, ...mobileUsers], initialMessage);

    // Send desktop-only notifications (pauseFilter already determined these users should get desktop)
    getNotificationJobsExpected().add(desktopUsers.length, { platform: 'desktop', message_type: 'channel' });
    const desktopResults = await Promise.allSettled(
      desktopUsers.map(async userId => {
        const result = await this.createNotification(userId, notificationData, { sendDesktop: true, sendMobile: false, ...previews.get(userId) });
        return { userId, deliveredViaApp: result.deliveredViaApp };
      })
    );

    // Send mobile-only notifications (pauseFilter already determined these users should get mobile)
    getNotificationJobsExpected().add(mobileUsers.length, { platform: 'mobile', message_type: 'channel' });
    const mobileResults = await Promise.allSettled(
      mobileUsers.map(async userId => {
        const result = await this.createNotification(userId, notificationData, { sendDesktop: false, sendMobile: true, previews: previews.get(userId)?.previews });
        return { userId, deliveredViaApp: result.deliveredViaApp };
      })
    );

    void this.sendOwnMessagePrefetchToMobile(senderId, notificationData);

    // Collect all users who were successfully notified via Spaces (WebSocket only)
    const deliveredUserIds = [
      ...desktopResults
        .filter((r): r is PromiseFulfilledResult<{ userId: string; deliveredViaApp: boolean }> => r.status === 'fulfilled')
        .filter(r => r.value.deliveredViaApp)
        .map(r => r.value.userId),
      ...mobileResults
        .filter((r): r is PromiseFulfilledResult<{ userId: string; deliveredViaApp: boolean }> => r.status === 'fulfilled')
        .filter(r => r.value.deliveredViaApp)
        .map(r => r.value.userId),
    ];

    return { deliveredUserIds: [...new Set(deliveredUserIds)] };
  }

  async createKeywordNotifications(
    userIds: string[],
    messageId: string,
    conversationId: string,
    channelId: string,
    channelName: string,
    senderId: string,
    senderName: string,
    cleanContent: string,
    workspaceId: string,
    matchedKeywordsByUser: Map<string, string[]>,
    isThreadMessage: boolean = false,
    senderPicture: string = '',
    prefetchedData?: PrefetchedFilterData,
    previewSource?: NotificationPreviewSource,
  ): Promise<{ deliveredUserIds: string[] }> {
    const recipientIds = userIds.filter(id => id !== senderId);
    if (recipientIds.length === 0) {
      return { deliveredUserIds: [] };
    }

    // Keyword matches break through like mentions: 'thread_mention' for thread
    // replies (notifies even unsubscribed users), 'mention' for top-level.
    const notificationContext = isThreadMessage ? 'thread_mention' : 'mention';
    const { desktopUsers, mobileUsers } = await notificationFilterService.filterUsers(
      recipientIds,
      channelId,
      false,
      notificationContext,
      { notificationType: NotificationType.MENTION },
      prefetchedData,
    );

    logger.info(`[Notification] Filtered keyword-match recipients`, {
      original: recipientIds.length,
      desktopUsers: desktopUsers.length,
      mobileUsers: mobileUsers.length,
      channelId,
      notificationContext,
    });

    const actionUrl = isThreadMessage
      ? `/${workspaceId}/chat/dir/${channelId}/${conversationId}#origin=${conversationId}&messageId=${messageId}`
      : `/${workspaceId}/chat/dir/${channelId}#origin=${conversationId}&messageId=${messageId}`;

    const { conversation: conversationData, initialMessage } = await fetchConversationForNotification(conversationId);

    const buildNotificationData = (userId: string) => ({
      title: `Matched a keyword in #${channelName}`,
      message: `${cleanContent.substring(0, 100)}${cleanContent.length > 100 ? '...' : ''}`,
      type: NotificationType.MENTION,
      relatedEntityType: 'message' as const,
      relatedEntityId: messageId,
      actionUrl,
      metadata: {
        channelId,
        conversationId,
        messageId,
        senderId,
        senderName,
        senderPicture,
        channelTitle: channelName,
        keywordMatch: true,
        matchedKeywords: matchedKeywordsByUser.get(userId) ?? [],
        conversation: conversationData,
      },
    });

    // Each device's preview, encrypted to its transit key (empty when notification encryption is off).
    const previews = await encryptNotificationPreviews(previewSource, [...desktopUsers, ...mobileUsers], initialMessage);

    getNotificationJobsExpected().add(desktopUsers.length, { platform: 'desktop', message_type: 'channel' });
    const desktopResults = await Promise.allSettled(
      desktopUsers.map(async userId => {
        const result = await this.createNotification(userId, buildNotificationData(userId), { sendDesktop: true, sendMobile: false, ...previews.get(userId) });
        return { userId, deliveredViaApp: result.deliveredViaApp };
      })
    );

    getNotificationJobsExpected().add(mobileUsers.length, { platform: 'mobile', message_type: 'channel' });
    const mobileResults = await Promise.allSettled(
      mobileUsers.map(async userId => {
        const result = await this.createNotification(userId, buildNotificationData(userId), { sendDesktop: false, sendMobile: true, previews: previews.get(userId)?.previews });
        return { userId, deliveredViaApp: result.deliveredViaApp };
      })
    );

    const deliveredUserIds = [
      ...desktopResults
        .filter((r): r is PromiseFulfilledResult<{ userId: string; deliveredViaApp: boolean }> => r.status === 'fulfilled')
        .filter(r => r.value.deliveredViaApp)
        .map(r => r.value.userId),
      ...mobileResults
        .filter((r): r is PromiseFulfilledResult<{ userId: string; deliveredViaApp: boolean }> => r.status === 'fulfilled')
        .filter(r => r.value.deliveredViaApp)
        .map(r => r.value.userId),
    ];

    return { deliveredUserIds: [...new Set(deliveredUserIds)] };
  }

  /**
   * Send mention notifications for canvas mentions.
   * Mirrors message mention flow: when canvas is in a channel, use "You were mentioned in #channelName".
   * Respects global pause and channel notification level (NONE = silenced).
   */
  async createCanvasMentionNotifications(
    userIds: string[],
    canvasId: string,
    canvasTitle: string,
    senderId: string,
    senderName: string,
    workspaceId: string,
    channelName?: string,
    blockId?: string,
    commentThreadId?: string,
    channelId?: string | null,
    mentionContext: 'canvas' | 'comment' = 'canvas',
  ): Promise<{ deliveredUserIds: string[] }> {
    const recipientIds = userIds.filter(id => id !== senderId);
    if (recipientIds.length === 0) {
      logger.info(`[NOTIFICATION-SERVICE] No recipients after filtering, skipping notification creation`);
      return { deliveredUserIds: [] };
    }

    // Apply pause and channel-level filtering.
    // If the canvas is in a channel, use channel-level settings; otherwise fall back to global pause only.
    // Canvas mentions use 'mention' context — delivered unless channel is muted (NONE) or notifications are paused.
    const { desktopUsers, mobileUsers } = channelId
      ? await notificationFilterService.filterUsers(recipientIds, channelId, false, 'mention', {
          notificationType: NotificationType.MENTION,
        })
      : await notificationFilterService.filterGlobalUsers(recipientIds, NotificationType.MENTION, 'mention');

    if (desktopUsers.length === 0 && mobileUsers.length === 0) {
      return { deliveredUserIds: [] };
    }

    getNotificationJobsExpected().add(desktopUsers.length + mobileUsers.length, { platform: 'desktop', message_type: 'channel' });

    // Mirror message mentions for canvas body; make comment mentions explicit.
    const isCommentMention = mentionContext === 'comment';
    const title = isCommentMention
      ? `You were mentioned in a comment on ${canvasTitle}`
      : channelName
        ? `You were mentioned in #${channelName}`
        : `You were mentioned in ${canvasTitle}`;
    const message = isCommentMention
      ? ''
      : channelName
        ? `${senderName} mentioned you in #${channelName}`
        : `${senderName} mentioned you in a canvas`;

    const notificationData = {
      title,
      message,
      type: NotificationType.MENTION,
      relatedEntityType: 'canvas' as const,
      relatedEntityId: canvasId,
      metadata: {
        canvasId,
        canvasTitle,
        senderId,
        ...(!isCommentMention ? { senderName } : {}),
        workspaceId,
        // Every other builder sends it; the client routes on the channel's type.
        ...(channelId ? { channelId } : {}),
        mentionContext,
        ...(blockId ? { blockId } : {}),
        ...(commentThreadId ? { commentThreadId } : {}),
      },
    };

    const canvasQueryParams = new URLSearchParams();
    if (blockId) canvasQueryParams.set('blockId', blockId);
    if (commentThreadId) canvasQueryParams.set('commentThreadId', commentThreadId);
    const queryString = canvasQueryParams.toString();
    const actionUrl = queryString
      ? `/${workspaceId}/chat/canvas/${canvasId}?${queryString}`
      : `/${workspaceId}/chat/canvas/${canvasId}`;

    // Send desktop-only notifications
    getNotificationJobsExpected().add(desktopUsers.length, { platform: 'desktop', message_type: 'channel' });
    const desktopResults = await Promise.allSettled(
      desktopUsers.map(async userId => {
        const result = await this.createNotification(
          userId,
          { ...notificationData, actionUrl },
          { sendDesktop: true, sendMobile: false },
        );
        return { userId, deliveredViaApp: result.deliveredViaApp };
      })
    );

    // Send mobile-only notifications
    getNotificationJobsExpected().add(mobileUsers.length, { platform: 'mobile', message_type: 'channel' });
    const mobileResults = await Promise.allSettled(
      mobileUsers.map(async userId => {
        const result = await this.createNotification(
          userId,
          { ...notificationData, actionUrl },
          { sendDesktop: false, sendMobile: true },
        );
        return { userId, deliveredViaApp: result.deliveredViaApp };
      })
    );

    const deliveredUserIds = [
      ...desktopResults
        .filter((r): r is PromiseFulfilledResult<{ userId: string; deliveredViaApp: boolean }> => r.status === 'fulfilled')
        .filter(r => r.value.deliveredViaApp)
        .map(r => r.value.userId),
      ...mobileResults
        .filter((r): r is PromiseFulfilledResult<{ userId: string; deliveredViaApp: boolean }> => r.status === 'fulfilled')
        .filter(r => r.value.deliveredViaApp)
        .map(r => r.value.userId),
    ];

    return { deliveredUserIds: [...new Set(deliveredUserIds)] };
  }

  async createCanvasSharedNotifications(
    recipientUserIds: string[],
    canvasId: string,
    canvasTitle: string,
    actorId: string,
    actorName: string,
    role: string,
    actorAction: 'canvas_shared' | 'canvas_role_changed' | 'canvas_access_revoked',
  ): Promise<{ deliveredUserIds: string[] }> {
    const recipientIds = recipientUserIds.filter(id => id !== actorId);

    if (recipientIds.length === 0) {
      return { deliveredUserIds: [] };
    }

    getNotificationJobsExpected().add(recipientIds.length, { platform: 'desktop', message_type: 'canvas' });

    const title = actorAction === 'canvas_shared'
      ? `${actorName} shared a canvas with you`
      : actorAction === 'canvas_access_revoked'
        ? `Your access to a canvas was revoked`
        : `${actorName} changed your role on ${canvasTitle}`;
    const message = actorAction === 'canvas_shared'
      ? `${actorName} shared "${canvasTitle}" with you as ${role}`
      : actorAction === 'canvas_access_revoked'
        ? `Your access to "${canvasTitle}" was revoked by ${actorName}`
        : `${actorName} changed your role to ${role} on "${canvasTitle}"`;

    const results = await Promise.allSettled(
      recipientIds.map(async userId => {
        await this.createNotification(userId, {
          title,
          message,
          type: 'CANVAS_SHARED' as NotificationType,
          relatedEntityType: 'canvas',
          relatedEntityId: canvasId,
          metadata: {
            canvasId,
            actorId,
            actorName,
            role,
            actorAction,
          },
        });
        return userId;
      })
    );

    const deliveredUserIds = results
      .filter((r): r is PromiseFulfilledResult<string> => r.status === 'fulfilled')
      .map(r => r.value);

    return { deliveredUserIds };
  }

  async createViewSharedNotifications(
    recipientUserIds: string[],
    viewId: string,
    viewName: string,
    actorId: string,
    actorName: string,
    actorAction: 'view_shared' | 'view_access_revoked',
  ): Promise<{ deliveredUserIds: string[] }> {
    const recipientIds = recipientUserIds.filter(id => id !== actorId);

    if (recipientIds.length === 0) {
      return { deliveredUserIds: [] };
    }

    getNotificationJobsExpected().add(recipientIds.length, { platform: 'desktop', message_type: 'saved_view' });

    const title = actorAction === 'view_shared'
      ? `${actorName} shared a view with you`
      : `Your access to a view was revoked`;
    const message = actorAction === 'view_shared'
      ? `${actorName} shared "${viewName}" with you`
      : `Your access to "${viewName}" was revoked by ${actorName}`;

    const results = await Promise.allSettled(
      recipientIds.map(async userId => {
        await this.createNotification(userId, {
          title,
          message,
          type: 'VIEW_SHARED' as NotificationType,
          relatedEntityType: 'saved_view',
          relatedEntityId: viewId,
          // Opens the view directly (ProjectViewBuilder). NotificationHandler
          // prefixes the workspace and navigates here on click; without it the
          // popup falls back to /chat.
          actionUrl: `/projects/views/${viewId}`,
          metadata: {
            viewId,
            actorId,
            actorName,
            actorAction,
          },
        });
        return userId;
      })
    );

    const deliveredUserIds = results
      .filter((r): r is PromiseFulfilledResult<string> => r.status === 'fulfilled')
      .map(r => r.value);

    return { deliveredUserIds };
  }

  async createRecordingSharedNotifications(
    recipientUserIds: string[],
    callId: string,
    recordingTitle: string,
    actorId: string,
    actorName: string,
    actorAction: 'recording_shared' | 'recording_access_changed' | 'recording_access_revoked',
    subject: string = 'recording',
    accessLabel?: string,
  ): Promise<{ deliveredUserIds: string[] }> {
    const recipientIds = recipientUserIds.filter(id => id !== actorId);

    if (recipientIds.length === 0) {
      return { deliveredUserIds: [] };
    }

    getNotificationJobsExpected().add(recipientIds.length, {
      platform: 'desktop',
      message_type: 'recording',
    });

    const isRevoked = actorAction === 'recording_access_revoked';
    const isChanged = actorAction === 'recording_access_changed';
    const title = isRevoked
      ? `${actorName} removed your access to a ${subject}`
      : isChanged
        ? `${actorName} changed your access to a ${subject}`
        : `${actorName} shared a ${subject} with you`;
    const message = isRevoked
      ? `${actorName} removed your access to "${recordingTitle}"`
      : isChanged
        ? accessLabel
          ? `${actorName} made you ${accessLabel} on "${recordingTitle}"`
          : `${actorName} changed your access to "${recordingTitle}"`
        : accessLabel
          ? `${actorName} shared "${recordingTitle}" with you as ${accessLabel}`
          : `${actorName} shared "${recordingTitle}" with you`;

    const results = await Promise.allSettled(
      recipientIds.map(async userId => {
        await this.createNotification(userId, {
          title,
          message,
          type: 'RECORDING_SHARED' as NotificationType,
          relatedEntityType: 'call',
          relatedEntityId: callId,
          metadata: {
            callId,
            actorId,
            actorName,
            actorAction,
            ...(accessLabel ? { accessLabel } : {}),
          },
        });
        return userId;
      }),
    );

    const deliveredUserIds = results
      .filter((result): result is PromiseFulfilledResult<string> => result.status === 'fulfilled')
      .map(result => result.value);

    return { deliveredUserIds };
  }

  async createSummaryTemplateSharedNotifications(
    recipientUserIds: string[],
    templateId: string,
    templateName: string,
    workspaceId: string,
    actorId: string,
    actorName: string,
    actorAction: 'summary_template_shared' | 'summary_template_access_revoked',
  ): Promise<{ deliveredUserIds: string[] }> {
    const recipientIds = recipientUserIds.filter(id => id !== actorId);
    if (recipientIds.length === 0) return { deliveredUserIds: [] };

    getNotificationJobsExpected().add(recipientIds.length, {
      platform: 'desktop',
      message_type: 'summary_template',
    });

    const isRevoked = actorAction === 'summary_template_access_revoked';
    const title = isRevoked
      ? `${actorName} removed your access to a summary template`
      : `${actorName} shared a summary template with you`;
    const message = isRevoked
      ? `${actorName} removed your access to "${templateName}"`
      : `${actorName} shared "${templateName}" with you`;
    const actionUrl = `/recordings?templates=1&summaryTemplateId=${encodeURIComponent(templateId)}`;

    const results = await Promise.allSettled(
      recipientIds.map(async userId => {
        await this.createNotification(userId, {
          title,
          message,
          type: NotificationType.SUMMARY_TEMPLATE_SHARED,
          relatedEntityType: 'summary_template',
          relatedEntityId: templateId,
          actionUrl,
          workspaceId,
          metadata: {
            summaryTemplateId: templateId,
            templateName,
            actorId,
            actorName,
            actorAction,
          },
        });
        return userId;
      }),
    );

    return {
      deliveredUserIds: results
        .filter((result): result is PromiseFulfilledResult<string> => result.status === 'fulfilled')
        .map(result => result.value),
    };
  }

  async createThreadReplyNotifications(
    userIds: string[],
    replyMessageId: string,
    conversationId: string,
    channelId: string,
    channelName: string,
    senderId: string,
    senderName: string,
    cleanContent: string,
    workspaceId: string,
    isDMChannel: boolean = false,
    senderPicture: string = '',
    prefetchedData?: PrefetchedFilterData,
    isGroupDM: boolean = false,
    previewSource?: NotificationPreviewSource,
  ): Promise<{ deliveredUserIds: string[] }> {
    const recipientIds = userIds.filter(id => id !== senderId);

    getNotificationJobsExpected().add(recipientIds.length, { platform: 'desktop', message_type: 'channel' });
    // Filter users based on device preferences, pause settings and notification level.
    // For DM channels, only device filter is applied (skips notification level checks).
    // context='thread_reply': ALL or THREADS_ONLY passes; MENTIONS_ONLY blocks (even for subscribed threads).
    const { desktopUsers, mobileUsers } = await notificationFilterService.filterUsers(
      recipientIds,
      channelId,
      isDMChannel,
      'thread_reply',
      { notificationType: NotificationType.THREAD_REPLY },
      prefetchedData,
      isGroupDM,
    );

    logger.info(`[Notification] Filtered thread reply recipients`, {
      original: recipientIds.length,
      desktopUsers: desktopUsers.length,
      mobileUsers: mobileUsers.length,
      channelId,
    });

    const { conversation: conversationData, initialMessage } = await fetchConversationForNotification(conversationId);

    const notificationData = {
      title: isDMChannel ? `New reply from ${senderName}` : `New reply in #${channelName}`,
      message: `${cleanContent.substring(0, 100)}${cleanContent.length > 100 ? '...' : ''}`,
      type: NotificationType.THREAD_REPLY,
      relatedEntityType: 'message' as const,
      relatedEntityId: replyMessageId,
      actionUrl: `/${workspaceId}/chat/${isDMChannel || isGroupDM ? 'dm' : 'dir'}/${channelId}/${conversationId}#origin=${conversationId}&messageId=${replyMessageId}`,
      metadata: {
        channelId,
        conversationId,
        messageId: replyMessageId,
        senderId,
        senderName,
        senderPicture,
        channelTitle: channelName,
        messageType: 'thread_reply',
        conversation: conversationData,
      },
    };

    // Each device's preview, encrypted to its transit key (empty when notification encryption is off).
    const previews = await encryptNotificationPreviews(previewSource, [...desktopUsers, ...mobileUsers], initialMessage);

    // Send desktop-only notifications (pauseFilter already determined these users should get desktop)
    getNotificationJobsExpected().add(desktopUsers.length, { platform: 'desktop', message_type: 'channel' });
    const desktopResults = await Promise.allSettled(
      desktopUsers.map(async userId => {
        const result = await this.createNotification(userId, notificationData, { sendDesktop: true, sendMobile: false, ...previews.get(userId) });
        return { userId, deliveredViaApp: result.deliveredViaApp };
      })
    );

    // Send mobile-only notifications (pauseFilter already determined these users should get mobile)
    getNotificationJobsExpected().add(mobileUsers.length, { platform: 'mobile', message_type: 'channel' });
    const mobileResults = await Promise.allSettled(
      mobileUsers.map(async userId => {
        const result = await this.createNotification(userId, notificationData, { sendDesktop: false, sendMobile: true, previews: previews.get(userId)?.previews });
        return { userId, deliveredViaApp: result.deliveredViaApp };
      })
    );

    void this.sendOwnMessagePrefetchToMobile(senderId, notificationData);

    // Collect all users who were successfully notified via Spaces
    const deliveredUserIds = [
      ...desktopResults
        .filter((r): r is PromiseFulfilledResult<{ userId: string; deliveredViaApp: boolean }> => r.status === 'fulfilled')
        .filter(r => r.value.deliveredViaApp)
        .map(r => r.value.userId),
      ...mobileResults
        .filter((r): r is PromiseFulfilledResult<{ userId: string; deliveredViaApp: boolean }> => r.status === 'fulfilled')
        .filter(r => r.value.deliveredViaApp)
        .map(r => r.value.userId),
    ];

    return { deliveredUserIds };
  }

  async createDirectMessageNotifications(
    recipientIds: string[],
    messageId: string,
    conversationId: string,
    channelId: string,
    senderId: string,
    senderName: string,
    cleanContent: string,
    workspaceId: string,
    scopeType: ChannelScopeType,
    senderPicture: string = '',
    channelName?: string,
    prefetchedData?: PrefetchedFilterData,
    previewSource?: NotificationPreviewSource,
  ): Promise<{ deliveredUserIds: string[] }> {
    if (recipientIds.length === 0) return { deliveredUserIds: [] };

    // 1:1 DMs use the DM shortcut path (NONE check only — level picker does not apply).
    // GROUP_DMs go through the regular channel path but skip the global preference
    // and default to ALL, matching 1:1 DM semantics for the system-level default.
    const isOneToOneDM = scopeType === ChannelScopeType.DM;
    const isGroupDM    = scopeType === ChannelScopeType.GROUP_DM;

    getNotificationJobsExpected().add(recipientIds.length, { platform: 'desktop', message_type: 'dm' });
    const { desktopUsers, mobileUsers } = await notificationFilterService.filterUsers(
      recipientIds,
      channelId,
      isOneToOneDM,
      isOneToOneDM ? 'mention' : 'channel_message',
      {},
      prefetchedData,
      isGroupDM,
    );

    logger.info(`[Notification] Filtered DM recipients`, {
      original: recipientIds.length,
      desktopUsers: desktopUsers.length,
      mobileUsers: mobileUsers.length,
      desktopUserIds: desktopUsers,
      mobileUserIds: mobileUsers,
      channelId,
    });

    const { conversation: conversationData, initialMessage } = await fetchConversationForNotification(conversationId);

    const notificationData = {
      title: scopeType === 'DM' ? `${senderName}` : (channelName ? `${channelName}` : `New Message from ${senderName}`),
      message: cleanContent.substring(0, 100) + (cleanContent.length > 100 ? '...' : ''),
      type: NotificationType.DIRECT_MESSAGE,
      relatedEntityType: 'message' as const,
      relatedEntityId: messageId,
      actionUrl: `/${workspaceId}/chat/dm/${channelId}#origin=${conversationId}&messageId=${messageId}`,
      metadata: {
        workspaceId,
        senderId,
        senderName,
        senderPicture,
        channelId,
        conversationId,
        messageId,
        scopeType,
        conversation: conversationData,
      },
    };

    // Each device's preview, encrypted to its transit key (empty when notification encryption is off).
    const previews = await encryptNotificationPreviews(previewSource, [...desktopUsers, ...mobileUsers], initialMessage);

    // Send desktop-only notifications (pauseFilter already determined these users should get desktop)
    getNotificationJobsExpected().add(desktopUsers.length, { platform: 'desktop', message_type: 'dm' });
    const desktopResults = await Promise.allSettled(
      desktopUsers.map(async recipientId => {
        const result = await this.createNotification(recipientId, notificationData, { sendDesktop: true, sendMobile: false, ...previews.get(recipientId) });
        return { userId: recipientId, deliveredViaApp: result.deliveredViaApp };
      })
    );

    // Send mobile-only notifications (pauseFilter already determined these users should get mobile)
    getNotificationJobsExpected().add(mobileUsers.length, { platform: 'mobile', message_type: 'dm' });
    const mobileResults = await Promise.allSettled(
      mobileUsers.map(async recipientId => {
        const result = await this.createNotification(recipientId, notificationData, { sendDesktop: false, sendMobile: true, previews: previews.get(recipientId)?.previews });
        return { userId: recipientId, deliveredViaApp: result.deliveredViaApp };
      })
    );

    void this.sendOwnMessagePrefetchToMobile(senderId, notificationData);

    const deliveredUserIds = [
      ...desktopResults
        .filter((r): r is PromiseFulfilledResult<{ userId: string; deliveredViaApp: boolean }> => r.status === 'fulfilled')
        .filter(r => r.value.deliveredViaApp)
        .map(r => r.value.userId),
      ...mobileResults
        .filter((r): r is PromiseFulfilledResult<{ userId: string; deliveredViaApp: boolean }> => r.status === 'fulfilled')
        .filter(r => r.value.deliveredViaApp)
        .map(r => r.value.userId),
    ];

    return { deliveredUserIds: [...new Set(deliveredUserIds)] };
  }

  async createParticipantAddedNotifications(
    userIds: string[],
    channelId: string,
    channelName: string,
    adderId: string,
    adderName: string,
    workspaceId: string
  ): Promise<void> {
    if (userIds.length === 0) return;

    const title = `Added to ${channelName}`;
    const message = `${adderName} added you to ${channelName}`;

    await Promise.allSettled(
      userIds.map(userId =>
        this.createNotification(userId, {
          title,
          message,
          type: NotificationType.DIRECT_MESSAGE,
          relatedEntityType: 'channel',
          relatedEntityId: channelId,
          actionUrl: `/${workspaceId}/chat/dir/${channelId}`,
          metadata: {
            channelId,
            addedBy: adderId,
            adderName,
          },
        })
      )
    );
  }

  async createFCMNotification(userId: string, data: NotificationData): Promise<void> {
    try {
      const shouldSendToMobile = await fcmPushService.hasActiveTokens(userId);
      if (!shouldSendToMobile) {
        return;
      }

      const sessions = await fcmPushService.getActiveSessionsWithTokens(userId);

      // Resolve the tenant ONCE. userId is fixed for this call, so leaving it to
      // createSessionNotification would repeat the same lookup for every session.
      const sessionData: NotificationData = {
        ...data,
        workspaceId: data.workspaceId ?? (await resolveWorkspaceIdFromModel(prisma, 'user', { id: userId })),
      };

      await Promise.allSettled(
        sessions.map(async (session) => {
          // Determine specific delivery method based on platform
          const deliveryMethod = session.platform === 'ios'
            ? NotificationDeliveryMethod.IOS
            : NotificationDeliveryMethod.ANDROID;

          // Create individual tracking entry for this session
          const sessionNotification = await this.createSessionNotification(
            userId,
            sessionData,
            deliveryMethod
          );

          const mobilePayload = {
            type: data.type,
            title: data.title,
            message: data.message,
            notificationId: sessionNotification.id, // Use the specific session notification ID
            actionUrl: data.actionUrl,
            relatedEntityType: data.relatedEntityType,
            relatedEntityId: data.relatedEntityId,
            metadata: data.metadata
          };

          try {
            await realTimeNotificationService.queueMobilePush(userId, session, mobilePayload);
          } catch (reason) {
            logger.error('Failed to queue mobile push notification', {
              userId,
              notificationId: sessionNotification.id,
              reason,
            });
          }
        })
      );
      logger.info('[NotificationService] Created FCM notifications for all sessions', {
        userId,
        type: data.type,
        sessionCount: sessions.length,
      });
    } catch (error) {
      logger.info('[NotificationService] Failed to create notification:', error);
      throw error;
    }
  }


  async getUserNotifications(userId: string, options: NotificationOptions = {}): Promise<any> {
    const { page = 1, limit = 20, status } = options;
    const offset = (page - 1) * limit;

    const [notifications, total] = await Promise.all([
      repositories.notifications.findByUserId(userId, {
        status,
        limit,
        offset,
      }),
      repositories.notifications.countByUserId(userId, status),
    ]);

    return {
      notifications,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    };
  }

  async markAsRead(notificationId: string, userId: string): Promise<void> {
    await repositories.notifications.markAsRead(notificationId, userId);
  }

  async dismiss(notificationId: string, userId: string): Promise<void> {
    await repositories.notifications.dismiss(notificationId, userId);
  }

  async markAllAsRead(userId: string): Promise<void> {
    // First, check what notifications exist before update
    const beforeCount = await repositories.notifications.countByUserId(userId, 'UNREAD');

    logger.info(`markAllAsRead: Found ${beforeCount} UNREAD notifications for user ${userId}`);

    await repositories.notifications.markAllAsRead(userId);

    logger.info(`markAllAsRead: Updated ${beforeCount} notifications to READ for user ${userId}`);

    // Verify the change
    const afterCount = await repositories.notifications.countByUserId(userId, 'UNREAD');

    logger.info(
      `markAllAsRead: After update, ${afterCount} UNREAD notifications remain for user ${userId}`
    );
  }

  async getUnreadCount(userId: string): Promise<number> {
    return repositories.notifications.countByUserId(userId, 'UNREAD');
  }

  async getWorkspaceNotificationCounts(memberId: string): Promise<
    Array<{
      workspaceId: string;
      userId: string;
      count: number;
    }>
  > {
    return getWorkspaceNotificationCountsQuery(memberId);
  }

  async getUserPreferences(userId: string): Promise<UserPreferences> {
    const preferences = await repositories.notificationPreferences.findByUserId(userId);

    // Default preferences for all notification types
    const defaultPrefs: UserPreferences = {
      TICKET_STATUS_CHANGE: { browserEnabled: true, emailEnabled: false, slackEnabled: false },
      TICKET_ASSIGNMENT: { browserEnabled: true, emailEnabled: false, slackEnabled: false },
      TICKET_REASSIGNMENT: { browserEnabled: true, emailEnabled: false, slackEnabled: false },
      TICKET_DUE_DATE_CHANGED: { browserEnabled: true, emailEnabled: false, slackEnabled: false },
      TICKET_PRIORITY_CHANGED: { browserEnabled: true, emailEnabled: false, slackEnabled: false },
      TICKET_USER_GROUP_CHANGED: { browserEnabled: true, emailEnabled: false, slackEnabled: false },
      TICKET_TITLE_CHANGED: { browserEnabled: true, emailEnabled: false, slackEnabled: false },
      TICKET_DESCRIPTION_CHANGED: { browserEnabled: true, emailEnabled: false, slackEnabled: false },
      TICKET_RCA_CREATED: { browserEnabled: true, emailEnabled: false, slackEnabled: false },
      TICKET_RCA_UPDATED: { browserEnabled: true, emailEnabled: false, slackEnabled: false },
      TICKET_SUBTICKET_ADDED: { browserEnabled: true, emailEnabled: false, slackEnabled: false },
      TICKET_RELATED_TICKET_ADDED: { browserEnabled: true, emailEnabled: false, slackEnabled: false },
      TICKET_RELATED_TICKET_REMOVED: { browserEnabled: true, emailEnabled: false, slackEnabled: false },
      CHANNEL_MESSAGE: { browserEnabled: true, emailEnabled: false, slackEnabled: false },
      MENTION: { browserEnabled: true, emailEnabled: false, slackEnabled: false },
      DIRECT_MESSAGE: { browserEnabled: true, emailEnabled: false, slackEnabled: false },
      WORKFLOW_COMPLETION: { browserEnabled: true, emailEnabled: false, slackEnabled: false },
      WORKFLOW_FAILURE: { browserEnabled: true, emailEnabled: false, slackEnabled: false },
    };

    // Override with user's actual preferences
    preferences.forEach((pref) => {
      defaultPrefs[pref.notificationType] = {
        browserEnabled: pref.browserEnabled,
        emailEnabled: pref.emailEnabled,
        slackEnabled: pref.slackEnabled,
      };
    });

    return defaultPrefs;
  }

  async updateUserPreferences(userId: string, preferences: UserPreferences): Promise<void> {
    // Filter out invalid notification types for migration (like old SYSTEM_ALERTS)
    const validNotificationTypes = [
      'TICKET_STATUS_CHANGE',
      'TICKET_ASSIGNMENT',
      'TICKET_REASSIGNMENT',
      'TICKET_DUE_DATE_CHANGED',
      'TICKET_PRIORITY_CHANGED',
      'TICKET_USER_GROUP_CHANGED',
      'TICKET_TITLE_CHANGED',
      'TICKET_DESCRIPTION_CHANGED',
      'TICKET_RCA_CREATED',
      'TICKET_RCA_UPDATED',
      'TICKET_SUBTICKET_ADDED',
      'TICKET_RELATED_TICKET_ADDED',
      'TICKET_RELATED_TICKET_REMOVED',
      'CHANNEL_MESSAGE',
      'MENTION',
      'DIRECT_MESSAGE',
      'WORKFLOW_COMPLETION',
      'WORKFLOW_FAILURE',
    ];

    const filteredPreferences = Object.entries(preferences).filter(([type]) =>
      validNotificationTypes.includes(type)
    );

    const updatePromises = filteredPreferences.map(([type, prefs]) => {
      return repositories.notificationPreferences.upsertPreference(userId, type, prefs);
    });

    await Promise.all(updatePromises);

    // Clean up any old invalid notification types
    const allUserPrefs = await repositories.notificationPreferences.findByUserId(userId);
    const invalidPrefs = allUserPrefs.filter(
      (pref) => !validNotificationTypes.includes(pref.notificationType)
    );

    for (const invalidPref of invalidPrefs) {
      await repositories.notificationPreferences.delete(invalidPref.id);
    }
  }

  async sendTicketAssignmentNotification(
    ticketId: string,
    assignedTo: string,
    assignedBy: string
  ): Promise<void> {
    try {
      const ticket = await prisma.ticket.findUnique({
        where: { id: ticketId },
        select: {
          id: true,
          xyneId: true,
          title: true,
          channelId: true,
          conversationId: true,
          workspaceId: true,
          channel: { select: { type: true } },
        },
      });
      if (!ticket) {
        logger.warn(`Ticket not found: ${ticketId}`);
        return;
      }

      // Apply pause and channel-level filtering before delivering.
      const { desktopUsers, mobileUsers } = ticket.channelId
        ? await notificationFilterService.filterUsers([assignedTo], ticket.channelId, false, 'mention', {
            notificationType: NotificationType.TICKET_ASSIGNMENT,
          })
        : await notificationFilterService.filterGlobalUsers([assignedTo], NotificationType.TICKET_ASSIGNMENT, 'mention');

      const receiveDesktop = desktopUsers.includes(assignedTo);
      const receiveMobile = mobileUsers.includes(assignedTo);

      if (!receiveDesktop && !receiveMobile) {
        return;
      }

      const actionUrl = buildTicketActionUrl(ticket, ticketId);

      await this.createNotification(assignedTo, {
        title: 'Ticket Assigned',
        message: `You have been assigned to ticket "${ticket.title}"`,
        type: NotificationType.TICKET_ASSIGNMENT,
        relatedEntityType: 'ticket',
        relatedEntityId: ticketId,
        actionUrl,
        metadata: {
          ticketId,
          assignedBy,
          channelId: ticket.channelId,
          conversationId: ticket.conversationId,
        },
      }, { sendDesktop: receiveDesktop, sendMobile: receiveMobile });
    } catch (error) {
      logger.error('Failed to send ticket assignment notification:', error);
    }
  }

  /**
   * Notify a user about a stage-change approval event. Used in three cases:
   *  - kind=REQUESTED → approver is being asked to review a newly submitted request
   *  - kind=APPROVED  → submitter is being told their request was approved
   *  - kind=REJECTED  → submitter is being told their request was rejected
   * Activity entries for these transitions are emitted separately by the
   * ticketStageRequest.upsert mutator (as system messages); this method only
   * handles the push-notification side.
   */
  async sendStageApprovalNotification(
    recipientUserId: string,
    ticketId: string,
    kind: 'REQUESTED' | 'APPROVED' | 'REJECTED',
    actorUserId: string,
    stageName: string | null,
  ): Promise<void> {
    try {
      const ticket = await prisma.ticket.findUnique({
        where: { id: ticketId },
        select: {
          id: true,
          xyneId: true,
          title: true,
          channelId: true,
          conversationId: true,
          workspaceId: true,
          channel: { select: { type: true } },
        },
      });
      if (!ticket) {
        logger.warn(`Stage approval notification: ticket not found: ${ticketId}`);
        return;
      }

      const notificationType: NotificationType =
        kind === 'REQUESTED'
          ? NotificationType.STAGE_APPROVAL_REQUESTED
          : kind === 'APPROVED'
            ? NotificationType.STAGE_APPROVAL_APPROVED
            : NotificationType.STAGE_APPROVAL_REJECTED;

      // Apply pause + channel-level filtering, same pattern as ticket-assignment.
      const { desktopUsers, mobileUsers } = ticket.channelId
        ? await notificationFilterService.filterUsers([recipientUserId], ticket.channelId, false, 'mention', {
            notificationType,
          })
        : await notificationFilterService.filterGlobalUsers([recipientUserId], notificationType, 'mention');

      const receiveDesktop = desktopUsers.includes(recipientUserId);
      const receiveMobile = mobileUsers.includes(recipientUserId);

      if (!receiveDesktop && !receiveMobile) {
        return;
      }

      const stageLabel = stageName ? ` for stage "${stageName}"` : '';
      const ticketLabel = ticket.title ? `"${ticket.title}"` : `#${ticket.xyneId}`;

      const title =
        kind === 'REQUESTED'
          ? 'Stage change requested'
          : kind === 'APPROVED'
            ? 'Stage change approved'
            : 'Stage change rejected';

      const message =
        kind === 'REQUESTED'
          ? `A stage change${stageLabel} on ticket ${ticketLabel} is awaiting your approval`
          : kind === 'APPROVED'
            ? `Your stage change${stageLabel} on ticket ${ticketLabel} was approved`
            : `Your stage change${stageLabel} on ticket ${ticketLabel} was rejected`;

      const actionUrl = buildTicketActionUrl(ticket, ticketId);

      await this.createNotification(recipientUserId, {
        title,
        message,
        type: notificationType,
        relatedEntityType: 'ticket',
        relatedEntityId: ticketId,
        actionUrl,
        metadata: {
          ticketId,
          actorUserId,
          channelId: ticket.channelId,
          conversationId: ticket.conversationId,
          stageName,
          kind,
        },
      }, { sendDesktop: receiveDesktop, sendMobile: receiveMobile });
    } catch (error) {
      logger.error('Failed to send stage approval notification:', error);
    }
  }

  async getStats(): Promise<any> {
    return await realTimeNotificationService.getStats();
  }

  async sendTicketReassignmentNotification(
    ticketId: string,
    recipients: string[],
    oldAssigneeName: string,
    newAssigneeName: string,
    actorId: string,
  ): Promise<void> {
    if (recipients.length === 0) return;

    try {
      const ticket = await prisma.ticket.findUnique({
        where: { id: ticketId },
        select: {
          id: true,
          xyneId: true,
          title: true,
          channelId: true,
          conversationId: true,
          workspaceId: true,
          channel: { select: { type: true } },
        },
      });
      if (!ticket) {
        logger.warn(`[NotificationService] Ticket not found: ${ticketId}`);
        return;
      }

      const actionUrl = buildTicketActionUrl(ticket, ticketId);

      const ticketDisplayId = ticket.xyneId || ticket.id;
      const title = 'Ticket Reassigned';
      const message = `Ticket '${ticketDisplayId}' reassigned from ${oldAssigneeName} to ${newAssigneeName}`;

      await Promise.allSettled(
        recipients.map(async (userId) => {
          if (userId === actorId) return;

          const { desktopUsers, mobileUsers } = ticket.channelId
            ? await notificationFilterService.filterUsers([userId], ticket.channelId, false, 'mention', {
                notificationType: NotificationType.TICKET_REASSIGNMENT,
              })
            : await notificationFilterService.filterGlobalUsers([userId], NotificationType.TICKET_REASSIGNMENT, 'mention');

          const receiveDesktop = desktopUsers.includes(userId);
          const receiveMobile = mobileUsers.includes(userId);

          if (!receiveDesktop && !receiveMobile) return;

          await this.createNotification(userId, {
            title,
            message,
            type: NotificationType.TICKET_REASSIGNMENT,
            relatedEntityType: 'ticket',
            relatedEntityId: ticketId,
            actionUrl,
            metadata: {
              ticketId,
              actorId,
              channelId: ticket.channelId,
              conversationId: ticket.conversationId,
            },
          }, { sendDesktop: receiveDesktop, sendMobile: receiveMobile });
        }),
      );
    } catch (error) {
      logger.error('[NotificationService] Failed to send ticket reassignment notification:', error);
    }
  }

  /**
   * Notifies the group's subscribed members (user_group_mappings.isNotified)
   * that no one could be assigned because every eligible candidate is at or
   * above the group's maxWorkload cap. Not tied to a specific ticket — fires
   * from the assignment engine itself, not a DB side-effect handler, since a
   * blocked assignment writes nothing for a handler to react to.
   */
  async sendMaxWorkloadReachedNotification(
    userGroupId: string,
    groupName: string,
    workspaceId: string,
    recipientUserIds: string[],
  ): Promise<void> {
    if (recipientUserIds.length === 0) return;

    try {
      const actionUrl = `/${workspaceId}/user-groups/${userGroupId}/assignment-config`;
      const title = 'Max workload reached';
      const message = `${groupName} is at max workload — no one was available for a new ticket.`;

      const { desktopUsers, mobileUsers } = await notificationFilterService.filterGlobalUsers(
        recipientUserIds,
        NotificationType.MAX_WORKLOAD_REACHED,
        'mention',
      );

      await Promise.allSettled(
        recipientUserIds.map(async (userId) => {
          // Activities tab entry is written unconditionally, same as
          // ticket-assignments-handler.ts — it's a persistent record, not a
          // push, so a user's desktop/mobile notification preferences (below)
          // shouldn't hide that this happened.
          await activityService.createActivity({
            userId,
            actorId: userId,
            actorAction: 'max_workload_reached',
            actionSource: 'user_group',
            actionSourceId: userGroupId,
            classification: ActivityClassification.FYI,
          });

          const receiveDesktop = desktopUsers.includes(userId);
          const receiveMobile = mobileUsers.includes(userId);
          if (!receiveDesktop && !receiveMobile) return;

          await this.createNotification(userId, {
            title,
            message,
            type: NotificationType.MAX_WORKLOAD_REACHED,
            relatedEntityType: 'user_group',
            relatedEntityId: userGroupId,
            actionUrl,
            workspaceId,
            metadata: { userGroupId },
          }, { sendDesktop: receiveDesktop, sendMobile: receiveMobile });
        }),
      );
    } catch (error) {
      logger.error('[NotificationService] Failed to send max workload reached notification:', error);
    }
  }

  /**
   * Tells the people who can reconnect it that the system disconnected a desk account.
   * `channelId` is absent for the workspace shared mailbox, which belongs to no desk.
   */
  async sendDeskAccountDisconnectedNotification(params: {
    sourceId: string;
    accountLabel: string;
    deskName?: string;
    workspaceId: string;
    channelId?: string;
    actionUrl: string;
    recipientUserIds: string[];
  }): Promise<void> {
    const { sourceId, accountLabel, deskName, workspaceId, channelId, actionUrl, recipientUserIds } = params;
    if (recipientUserIds.length === 0) return;

    try {
      const title = 'Account disconnected';
      const message = `${accountLabel} was disconnected${deskName ? ` from ${deskName}` : ''}. Reconnect it in desk settings.`;

      const { desktopUsers, mobileUsers } = await notificationFilterService.filterGlobalUsers(
        recipientUserIds,
        NotificationType.DESK_ACCOUNT_DISCONNECTED,
        'mention',
      );

      await realTimeNotificationService.initialize();

      const notify = (userId: string, sendDesktop: boolean, sendMobile: boolean) =>
        this.createNotification(userId, {
          title,
          message,
          type: NotificationType.DESK_ACCOUNT_DISCONNECTED,
          relatedEntityType: 'external_source',
          relatedEntityId: sourceId,
          actionUrl,
          workspaceId,
          metadata: { sourceId, ...(channelId && { channelId }) },
        }, { sendDesktop, sendMobile });

      const results = await Promise.allSettled(
        recipientUserIds.map(async (userId) => {
          await activityService.createActivity({
            userId,
            actorId: userId,
            workspaceId,
            actorAction: 'desk_account_disconnected',
            actionSource: channelId ? 'channel' : 'workspace',
            actionSourceId: channelId ?? workspaceId,
            ...(channelId && { channelId }),
            classification: ActivityClassification.ACTIONABLE,
          });

          const receiveDesktop = desktopUsers.includes(userId);
          const receiveMobile = mobileUsers.includes(userId);
          if (!receiveDesktop && !receiveMobile) return;

          await notify(userId, receiveDesktop, receiveMobile);
        }),
      );
      for (const result of results) {
        if (result.status === 'rejected') {
          logger.error('[NotificationService] Desk account disconnected notification failed for a recipient:', result.reason);
        }
      }
    } catch (error) {
      logger.error('[NotificationService] Failed to send desk account disconnected notification:', error);
    }
  }

  /**
   * Desktop/mobile push for subscribers (user_group_mappings.isNotified) when a
   * user pauses ticket assignment. The Activities-tab entry is created
   * separately by userAssignmentStateService (activityService.createActivities),
   * matching the pre-existing AssignmentPauseActivity renderer's shape — this
   * method only handles the push side.
   */
  async sendAssignmentPauseNotification(
    pausedUserId: string,
    pausedUserName: string,
    workspaceId: string,
    recipientUserIds: string[],
    unavailableUntil: number,
  ): Promise<void> {
    if (recipientUserIds.length === 0) return;

    try {
      const availableAt = new Date(unavailableUntil).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
      const title = 'Ticket assignment paused';
      const message = `${pausedUserName} paused from ticket assignment until ${availableAt}.`;

      const { desktopUsers, mobileUsers } = await notificationFilterService.filterGlobalUsers(
        recipientUserIds,
        NotificationType.ASSIGNMENT_PAUSED,
        'mention',
      );

      await Promise.allSettled(
        recipientUserIds.map(async (userId) => {
          const receiveDesktop = desktopUsers.includes(userId);
          const receiveMobile = mobileUsers.includes(userId);
          if (!receiveDesktop && !receiveMobile) return;

          await this.createNotification(userId, {
            title,
            message,
            type: NotificationType.ASSIGNMENT_PAUSED,
            relatedEntityType: 'user',
            relatedEntityId: pausedUserId,
            workspaceId,
            metadata: { pausedUserId },
          }, { sendDesktop: receiveDesktop, sendMobile: receiveMobile });
        }),
      );
    } catch (error) {
      logger.error('[NotificationService] Failed to send assignment pause notification:', error);
    }
  }

  /**
   * Desktop/mobile push counterpart to sendAssignmentPauseNotification, fired
   * when the user resumes. See that method's docstring for the activity-vs-push
   * split.
   */
  async sendAssignmentResumeNotification(
    resumedUserId: string,
    resumedUserName: string,
    workspaceId: string,
    recipientUserIds: string[],
  ): Promise<void> {
    if (recipientUserIds.length === 0) return;

    try {
      const title = 'Ticket assignment resumed';
      const message = `${resumedUserName} resumed ticket assignment.`;

      const { desktopUsers, mobileUsers } = await notificationFilterService.filterGlobalUsers(
        recipientUserIds,
        NotificationType.ASSIGNMENT_RESUMED,
        'mention',
      );

      await Promise.allSettled(
        recipientUserIds.map(async (userId) => {
          const receiveDesktop = desktopUsers.includes(userId);
          const receiveMobile = mobileUsers.includes(userId);
          if (!receiveDesktop && !receiveMobile) return;

          await this.createNotification(userId, {
            title,
            message,
            type: NotificationType.ASSIGNMENT_RESUMED,
            relatedEntityType: 'user',
            relatedEntityId: resumedUserId,
            workspaceId,
            metadata: { resumedUserId },
          }, { sendDesktop: receiveDesktop, sendMobile: receiveMobile });
        }),
      );
    } catch (error) {
      logger.error('[NotificationService] Failed to send assignment resume notification:', error);
    }
  }

  async sendTicketDueDateChangedNotification(
    ticketId: string,
    recipients: string[],
    newDueDate: string,
    actorId: string,
  ): Promise<void> {
    if (recipients.length === 0) return;

    try {
      const ticket = await prisma.ticket.findUnique({
        where: { id: ticketId },
        select: {
          id: true,
          xyneId: true,
          title: true,
          channelId: true,
          conversationId: true,
          workspaceId: true,
          channel: { select: { type: true } },
        },
      });
      if (!ticket) {
        logger.warn(`[NotificationService] Ticket not found: ${ticketId}`);
        return;
      }

      const actionUrl = buildTicketActionUrl(ticket, ticketId);

      const ticketDisplayId = ticket.xyneId || ticket.id;
      const title = 'Due Date Changed';
      const message = `Due date for ticket '${ticketDisplayId}' changed to ${newDueDate}`;

      await Promise.allSettled(
        recipients.map(async (userId) => {
          if (userId === actorId) return;

          const { desktopUsers, mobileUsers } = ticket.channelId
            ? await notificationFilterService.filterUsers([userId], ticket.channelId, false, 'mention', {
                notificationType: NotificationType.TICKET_DUE_DATE_CHANGED,
              })
            : await notificationFilterService.filterGlobalUsers([userId], NotificationType.TICKET_DUE_DATE_CHANGED, 'mention');

          const receiveDesktop = desktopUsers.includes(userId);
          const receiveMobile = mobileUsers.includes(userId);

          if (!receiveDesktop && !receiveMobile) return;

          await this.createNotification(userId, {
            title,
            message,
            type: NotificationType.TICKET_DUE_DATE_CHANGED,
            relatedEntityType: 'ticket',
            relatedEntityId: ticketId,
            actionUrl,
            metadata: {
              ticketId,
              actorId,
              channelId: ticket.channelId,
              conversationId: ticket.conversationId,
              newDueDate,
            },
          }, { sendDesktop: receiveDesktop, sendMobile: receiveMobile });
        }),
      );
    } catch (error) {
      logger.error('[NotificationService] Failed to send ticket due date changed notification:', error);
    }
  }

  /**
   * Planning-risk detected/reopened : the current stage deadline is later than
   * the ticket due date, not yet overdue. Sent only to "action recipients" (awareness
   * recipients who also satisfy the board's ETA-update permission policy) - unlike every
   * other ticket notification here, which goes to the full awareness set - since a
   * planning-risk alert is only actionable for someone who can actually change the due
   * date or stage deadline. Caller is responsible for the "once per fingerprint" dedup
   * (comparing the previous vs. new fingerprint before calling).
   */
  async sendPlanningRiskDetectedNotification(
    ticketId: string,
    actionRecipients: string[],
    details: { stageDeadline: number; ticketDue: number },
  ): Promise<void> {
    if (actionRecipients.length === 0) return;

    try {
      const ticket = await prisma.ticket.findUnique({
        where: { id: ticketId },
        select: {
          id: true,
          xyneId: true,
          title: true,
          channelId: true,
          conversationId: true,
          workspaceId: true,
          channel: { select: { type: true } },
        },
      });
      if (!ticket) {
        logger.warn('[NotificationService] Ticket not found', { ticketId });
        return;
      }

      const actionUrl = buildTicketActionUrl(ticket, ticketId);
      const ticketDisplayId = ticket.xyneId || ticket.id;
      const title = 'Planning Risk';
      const message = `Ticket '${ticketDisplayId}' has a stage deadline later than its due date`;

      await Promise.allSettled(
        actionRecipients.map(async (userId) => {
          const { desktopUsers, mobileUsers } = ticket.channelId
            ? await notificationFilterService.filterUsers([userId], ticket.channelId, false, 'mention', {
                notificationType: NotificationType.TICKET_ETA_PLANNING_RISK,
              })
            : await notificationFilterService.filterGlobalUsers([userId], NotificationType.TICKET_ETA_PLANNING_RISK, 'mention');

          const receiveDesktop = desktopUsers.includes(userId);
          const receiveMobile = mobileUsers.includes(userId);

          if (!receiveDesktop && !receiveMobile) return;

          await this.createNotification(userId, {
            title,
            message,
            type: NotificationType.TICKET_ETA_PLANNING_RISK,
            relatedEntityType: 'ticket',
            relatedEntityId: ticketId,
            actionUrl,
            metadata: {
              ticketId,
              channelId: ticket.channelId,
              conversationId: ticket.conversationId,
              stageDeadline: details.stageDeadline,
              ticketDue: details.ticketDue,
            },
          }, { sendDesktop: receiveDesktop, sendMobile: receiveMobile });
        }),
      );
    } catch (error) {
      logger.error('[NotificationService] Failed to send planning risk notification:', error);
    }
  }

  /**
   * Shared pipeline for status-like ticket events - same TICKET_STATUS_CHANGE
   * preferences and delivery for every flavour. Callers own the finished copy;
   * the fetch below is only for routing (channel, conversation, actionUrl).
   */
  private async sendStatusChangeNotification(
    ticketId: string,
    recipients: string[],
    actorId: string,
    content: {
      title: string;
      message: string;
      metadata?: Record<string, unknown>;
    },
  ): Promise<void> {
    if (recipients.length === 0) return;

    try {
      const ticket = await prisma.ticket.findUnique({
        where: { id: ticketId },
        select: {
          id: true,
          xyneId: true,
          title: true,
          channelId: true,
          conversationId: true,
          workspaceId: true,
          channel: { select: { type: true } },
        },
      });
      if (!ticket) {
        logger.warn(`[NotificationService] Ticket not found: ${ticketId}`);
        return;
      }

      const actionUrl = buildTicketActionUrl(ticket, ticketId);

      const { title, message } = content;

      await Promise.allSettled(
        recipients.map(async (userId) => {
          if (userId === actorId) return;

          const { desktopUsers, mobileUsers } = ticket.channelId
            ? await notificationFilterService.filterUsers([userId], ticket.channelId, false, 'mention', {
                notificationType: NotificationType.TICKET_STATUS_CHANGE,
              })
            : await notificationFilterService.filterGlobalUsers([userId], NotificationType.TICKET_STATUS_CHANGE, 'mention');

          const receiveDesktop = desktopUsers.includes(userId);
          const receiveMobile = mobileUsers.includes(userId);

          if (!receiveDesktop && !receiveMobile) return;

          await this.createNotification(userId, {
            title,
            message,
            type: NotificationType.TICKET_STATUS_CHANGE,
            relatedEntityType: 'ticket',
            relatedEntityId: ticketId,
            actionUrl,
            metadata: {
              ticketId,
              actorId,
              channelId: ticket.channelId,
              conversationId: ticket.conversationId,
              ...(content.metadata ?? {}),
            },
          }, { sendDesktop: receiveDesktop, sendMobile: receiveMobile });
        }),
      );
    } catch (error) {
      logger.error('[NotificationService] Failed to send ticket status change notification:', error);
    }
  }

  /** A ticket moved stage/status. `ticketDisplayId` is the xyneId the caller already holds. */
  async sendTicketStatusChangeNotification(
    ticketId: string,
    recipients: string[],
    newStatus: string,
    actorId: string,
    ticketDisplayId: string,
  ): Promise<void> {
    await this.sendStatusChangeNotification(ticketId, recipients, actorId, {
      title: 'Status Changed',
      message: `Ticket '${ticketDisplayId}' status changed to ${newStatus}`,
      metadata: { newStatus },
    });
  }

  /**
   * A release carrying the dev ticket changed status. Push copy names both
   * sides - the dev ticket the reader owns and the release carrying it -
   * because a push arrives outside any thread.
   */
  async sendTicketReleaseStatusChangeNotification(
    ticketId: string,
    ticketXyneId: string,
    recipients: string[],
    actorId: string,
    release: { id: string; xyneId: string },
    releaseStatus: TicketStatusV2,
  ): Promise<void> {
    await this.sendStatusChangeNotification(ticketId, recipients, actorId, {
      title: `Release update: ${release.xyneId}`,
      message: buildReleaseStatusPushMessage(releaseStatus, release.xyneId, ticketXyneId),
      metadata: {
        isReleaseUpdate: true,
        releaseStatus,
        releaseTicketId: release.id,
      },
    });
  }

  async sendTicketPriorityChangeNotification(
    ticketId: string,
    recipients: string[],
    oldPriority: string,
    newPriority: string,
    actorId: string,
  ): Promise<void> {
    if (recipients.length === 0) return;

    try {
      const ticket = await prisma.ticket.findUnique({
        where: { id: ticketId },
        select: {
          id: true,
          xyneId: true,
          title: true,
          channelId: true,
          conversationId: true,
          workspaceId: true,
          channel: { select: { type: true } },
        },
      });
      if (!ticket) {
        logger.warn(`[NotificationService] Ticket not found: ${ticketId}`);
        return;
      }

      const actionUrl = buildTicketActionUrl(ticket, ticketId);

      const ticketDisplayId = ticket.xyneId || ticket.id;
      const title = 'Priority Changed';
      const message = `Ticket '${ticketDisplayId}' priority changed from ${oldPriority} to ${newPriority}`;

      await Promise.allSettled(
        recipients.map(async (userId) => {
          if (userId === actorId) return;

          const { desktopUsers, mobileUsers } = ticket.channelId
            ? await notificationFilterService.filterUsers([userId], ticket.channelId, false, 'mention', {
                notificationType: NotificationType.TICKET_PRIORITY_CHANGED,
              })
            : await notificationFilterService.filterGlobalUsers([userId], NotificationType.TICKET_PRIORITY_CHANGED, 'mention');

          const receiveDesktop = desktopUsers.includes(userId);
          const receiveMobile = mobileUsers.includes(userId);

          if (!receiveDesktop && !receiveMobile) return;

          await this.createNotification(userId, {
            title,
            message,
            type: NotificationType.TICKET_PRIORITY_CHANGED,
            relatedEntityType: 'ticket',
            relatedEntityId: ticketId,
            actionUrl,
            metadata: {
              ticketId,
              actorId,
              channelId: ticket.channelId,
              conversationId: ticket.conversationId,
              oldPriority,
              newPriority,
            },
          }, { sendDesktop: receiveDesktop, sendMobile: receiveMobile });
        }),
      );
    } catch (error) {
      logger.error('[NotificationService] Failed to send ticket priority change notification:', error);
    }
  }

  async sendTicketUserGroupChangeNotification(
    ticketId: string,
    recipients: string[],
    newUserGroupName: string,
    actorId: string,
  ): Promise<void> {
    if (recipients.length === 0) return;

    try {
      const ticket = await prisma.ticket.findUnique({
        where: { id: ticketId },
        select: {
          id: true,
          xyneId: true,
          title: true,
          channelId: true,
          conversationId: true,
          workspaceId: true,
          channel: { select: { type: true } },
        },
      });
      if (!ticket) {
        logger.warn(`[NotificationService] Ticket not found: ${ticketId}`);
        return;
      }

      const actionUrl = buildTicketActionUrl(ticket, ticketId);

      const ticketDisplayId = ticket.xyneId || ticket.id;
      const title = 'User Group Changed';
      const message = `Ticket '${ticketDisplayId}' assigned to user group ${newUserGroupName}`;

      await Promise.allSettled(
        recipients.map(async (userId) => {
          if (userId === actorId) return;

          const { desktopUsers, mobileUsers } = ticket.channelId
            ? await notificationFilterService.filterUsers([userId], ticket.channelId, false, 'mention', {
                notificationType: NotificationType.TICKET_USER_GROUP_CHANGED,
              })
            : await notificationFilterService.filterGlobalUsers([userId], NotificationType.TICKET_USER_GROUP_CHANGED, 'mention');

          const receiveDesktop = desktopUsers.includes(userId);
          const receiveMobile = mobileUsers.includes(userId);

          if (!receiveDesktop && !receiveMobile) return;

          await this.createNotification(userId, {
            title,
            message,
            type: NotificationType.TICKET_USER_GROUP_CHANGED,
            relatedEntityType: 'ticket',
            relatedEntityId: ticketId,
            actionUrl,
            metadata: {
              ticketId,
              actorId,
              channelId: ticket.channelId,
              conversationId: ticket.conversationId,
              newUserGroupName,
            },
          }, { sendDesktop: receiveDesktop, sendMobile: receiveMobile });
        }),
      );
    } catch (error) {
      logger.error('[NotificationService] Failed to send ticket user group change notification:', error);
    }
  }

  async sendTicketTitleChangeNotification(
    ticketId: string,
    recipients: string[],
    newTitle: string,
    actorId: string,
  ): Promise<void> {
    if (recipients.length === 0) return;

    try {
      const ticket = await prisma.ticket.findUnique({
        where: { id: ticketId },
        select: {
          id: true,
          xyneId: true,
          title: true,
          channelId: true,
          conversationId: true,
          workspaceId: true,
          channel: { select: { type: true } },
        },
      });
      if (!ticket) {
        logger.warn(`[NotificationService] Ticket not found: ${ticketId}`);
        return;
      }

      const actionUrl = buildTicketActionUrl(ticket, ticketId);

      const ticketDisplayId = ticket.xyneId || ticket.id;
      const title = 'Title Changed';
      const message = `Ticket '${ticketDisplayId}' renamed to ${newTitle}`;

      await Promise.allSettled(
        recipients.map(async (userId) => {
          if (userId === actorId) return;

          const { desktopUsers, mobileUsers } = ticket.channelId
            ? await notificationFilterService.filterUsers([userId], ticket.channelId, false, 'mention', {
                notificationType: NotificationType.TICKET_TITLE_CHANGED,
              })
            : await notificationFilterService.filterGlobalUsers([userId], NotificationType.TICKET_TITLE_CHANGED, 'mention');

          const receiveDesktop = desktopUsers.includes(userId);
          const receiveMobile = mobileUsers.includes(userId);

          if (!receiveDesktop && !receiveMobile) return;

          await this.createNotification(userId, {
            title,
            message,
            type: NotificationType.TICKET_TITLE_CHANGED,
            relatedEntityType: 'ticket',
            relatedEntityId: ticketId,
            actionUrl,
            metadata: {
              ticketId,
              actorId,
              channelId: ticket.channelId,
              conversationId: ticket.conversationId,
              newTitle,
            },
          }, { sendDesktop: receiveDesktop, sendMobile: receiveMobile });
        }),
      );
    } catch (error) {
      logger.error('[NotificationService] Failed to send ticket title change notification:', error);
    }
  }

  async sendTicketDescriptionChangeNotification(
    ticketId: string,
    recipients: string[],
    actorId: string,
  ): Promise<void> {
    if (recipients.length === 0) return;

    try {
      const ticket = await prisma.ticket.findUnique({
        where: { id: ticketId },
        select: {
          id: true,
          xyneId: true,
          title: true,
          channelId: true,
          conversationId: true,
          workspaceId: true,
          channel: { select: { type: true } },
        },
      });
      if (!ticket) {
        logger.warn(`[NotificationService] Ticket not found: ${ticketId}`);
        return;
      }

      const actionUrl = buildTicketActionUrl(ticket, ticketId);

      const ticketDisplayId = ticket.xyneId || ticket.id;
      const title = 'Description Updated';
      const message = `Ticket '${ticketDisplayId}' description was updated`;

      await Promise.allSettled(
        recipients.map(async (userId) => {
          if (userId === actorId) return;

          const { desktopUsers, mobileUsers } = ticket.channelId
            ? await notificationFilterService.filterUsers([userId], ticket.channelId, false, 'mention', {
                notificationType: NotificationType.TICKET_DESCRIPTION_CHANGED,
              })
            : await notificationFilterService.filterGlobalUsers([userId], NotificationType.TICKET_DESCRIPTION_CHANGED, 'mention');

          const receiveDesktop = desktopUsers.includes(userId);
          const receiveMobile = mobileUsers.includes(userId);

          if (!receiveDesktop && !receiveMobile) return;

          await this.createNotification(userId, {
            title,
            message,
            type: NotificationType.TICKET_DESCRIPTION_CHANGED,
            relatedEntityType: 'ticket',
            relatedEntityId: ticketId,
            actionUrl,
            metadata: {
              ticketId,
              actorId,
              channelId: ticket.channelId,
              conversationId: ticket.conversationId,
            },
          }, { sendDesktop: receiveDesktop, sendMobile: receiveMobile });
        }),
      );
    } catch (error) {
      logger.error('[NotificationService] Failed to send ticket description change notification:', error);
    }
  }

  async sendTicketRcaCreatedNotification(
    ticketId: string,
    recipients: string[],
    actorId: string,
  ): Promise<void> {
    if (recipients.length === 0) return;

    try {
      const ticket = await prisma.ticket.findUnique({
        where: { id: ticketId },
        select: {
          id: true,
          xyneId: true,
          title: true,
          channelId: true,
          conversationId: true,
          workspaceId: true,
          channel: { select: { type: true } },
        },
      });
      if (!ticket) {
        logger.warn(`[NotificationService] Ticket not found: ${ticketId}`);
        return;
      }

      const actionUrl = buildTicketActionUrl(ticket, ticketId);

      const ticketDisplayId = ticket.xyneId || ticket.id;
      const title = 'RCA Added';
      const message = `An RCA was added to ticket '${ticketDisplayId}'`;

      await Promise.allSettled(
        recipients.map(async (userId) => {
          if (userId === actorId) return;

          const { desktopUsers, mobileUsers } = ticket.channelId
            ? await notificationFilterService.filterUsers([userId], ticket.channelId, false, 'mention', {
                notificationType: NotificationType.TICKET_RCA_CREATED,
              })
            : await notificationFilterService.filterGlobalUsers([userId], NotificationType.TICKET_RCA_CREATED, 'mention');

          const receiveDesktop = desktopUsers.includes(userId);
          const receiveMobile = mobileUsers.includes(userId);

          if (!receiveDesktop && !receiveMobile) return;

          await this.createNotification(userId, {
            title,
            message,
            type: NotificationType.TICKET_RCA_CREATED,
            relatedEntityType: 'ticket',
            relatedEntityId: ticketId,
            actionUrl,
            metadata: {
              ticketId,
              actorId,
              channelId: ticket.channelId,
              conversationId: ticket.conversationId,
            },
          }, { sendDesktop: receiveDesktop, sendMobile: receiveMobile });
        }),
      );
    } catch (error) {
      logger.error('[NotificationService] Failed to send ticket RCA created notification:', error);
    }
  }

  async sendTicketRcaUpdatedNotification(
    ticketId: string,
    recipients: string[],
    actorId: string,
  ): Promise<void> {
    if (recipients.length === 0) return;

    try {
      const ticket = await prisma.ticket.findUnique({
        where: { id: ticketId },
        select: {
          id: true,
          xyneId: true,
          title: true,
          channelId: true,
          conversationId: true,
          workspaceId: true,
          channel: { select: { type: true } },
        },
      });
      if (!ticket) {
        logger.warn(`[NotificationService] Ticket not found: ${ticketId}`);
        return;
      }

      const actionUrl = buildTicketActionUrl(ticket, ticketId);

      const ticketDisplayId = ticket.xyneId || ticket.id;
      const title = 'RCA Updated';
      const message = `RCA was updated for ticket '${ticketDisplayId}'`;

      await Promise.allSettled(
        recipients.map(async (userId) => {
          if (userId === actorId) return;

          const { desktopUsers, mobileUsers } = ticket.channelId
            ? await notificationFilterService.filterUsers([userId], ticket.channelId, false, 'mention', {
                notificationType: NotificationType.TICKET_RCA_UPDATED,
              })
            : await notificationFilterService.filterGlobalUsers([userId], NotificationType.TICKET_RCA_UPDATED, 'mention');

          const receiveDesktop = desktopUsers.includes(userId);
          const receiveMobile = mobileUsers.includes(userId);

          if (!receiveDesktop && !receiveMobile) return;

          await this.createNotification(userId, {
            title,
            message,
            type: NotificationType.TICKET_RCA_UPDATED,
            relatedEntityType: 'ticket',
            relatedEntityId: ticketId,
            actionUrl,
            metadata: {
              ticketId,
              actorId,
              channelId: ticket.channelId,
              conversationId: ticket.conversationId,
            },
          }, { sendDesktop: receiveDesktop, sendMobile: receiveMobile });
        }),
      );
    } catch (error) {
      logger.error('[NotificationService] Failed to send ticket RCA updated notification:', error);
    }
  }

  async sendTicketSubticketAddedNotification(
    ticketId: string,
    recipients: string[],
    subticketTitle: string,
    actorId: string,
  ): Promise<void> {
    if (recipients.length === 0) return;

    try {
      const ticket = await prisma.ticket.findUnique({
        where: { id: ticketId },
        select: {
          id: true,
          xyneId: true,
          title: true,
          channelId: true,
          conversationId: true,
          workspaceId: true,
          channel: { select: { type: true } },
        },
      });
      if (!ticket) {
        logger.warn(`[NotificationService] Ticket not found: ${ticketId}`);
        return;
      }

      const actionUrl = buildTicketActionUrl(ticket, ticketId);

      const ticketDisplayId = ticket.xyneId || ticket.id;
      const title = 'Sub-ticket Added';
      const message = `Sub-ticket "${subticketTitle}" was added to ticket '${ticketDisplayId}'`;

      await Promise.allSettled(
        recipients.map(async (userId) => {
          if (userId === actorId) return;

          const { desktopUsers, mobileUsers } = ticket.channelId
            ? await notificationFilterService.filterUsers([userId], ticket.channelId, false, 'mention', {
                notificationType: NotificationType.TICKET_SUBTICKET_ADDED,
              })
            : await notificationFilterService.filterGlobalUsers([userId], NotificationType.TICKET_SUBTICKET_ADDED, 'mention');

          const receiveDesktop = desktopUsers.includes(userId);
          const receiveMobile = mobileUsers.includes(userId);

          if (!receiveDesktop && !receiveMobile) return;

          await this.createNotification(userId, {
            title,
            message,
            type: NotificationType.TICKET_SUBTICKET_ADDED,
            relatedEntityType: 'ticket',
            relatedEntityId: ticketId,
            actionUrl,
            metadata: {
              ticketId,
              actorId,
              channelId: ticket.channelId,
              conversationId: ticket.conversationId,
              subticketTitle,
            },
          }, { sendDesktop: receiveDesktop, sendMobile: receiveMobile });
        }),
      );
    } catch (error) {
      logger.error('[NotificationService] Failed to send ticket subticket added notification:', error);
    }
  }

  async sendTicketRelatedTicketAddedNotification(
    ticketId: string,
    recipients: string[],
    relatedTicketTitle: string,
    relationType: string,
    actorId: string,
  ): Promise<void> {
    if (recipients.length === 0) return;

    try {
      const ticket = await prisma.ticket.findUnique({
        where: { id: ticketId },
        select: {
          id: true,
          xyneId: true,
          title: true,
          channelId: true,
          conversationId: true,
          workspaceId: true,
          channel: { select: { type: true } },
        },
      });
      if (!ticket) {
        logger.warn(`[NotificationService] Ticket not found: ${ticketId}`);
        return;
      }

      const actionUrl = buildTicketActionUrl(ticket, ticketId);

      const ticketDisplayId = ticket.xyneId || ticket.id;
      const title = 'Related Ticket Added';
      const message = `Related ticket "${relatedTicketTitle}" (${relationType}) was linked to ticket '${ticketDisplayId}'`;

      await Promise.allSettled(
        recipients.map(async (userId) => {
          if (userId === actorId) return;

          const { desktopUsers, mobileUsers } = ticket.channelId
            ? await notificationFilterService.filterUsers([userId], ticket.channelId, false, 'mention', {
                notificationType: NotificationType.TICKET_RELATED_TICKET_ADDED,
              })
            : await notificationFilterService.filterGlobalUsers([userId], NotificationType.TICKET_RELATED_TICKET_ADDED, 'mention');

          const receiveDesktop = desktopUsers.includes(userId);
          const receiveMobile = mobileUsers.includes(userId);

          if (!receiveDesktop && !receiveMobile) return;

          await this.createNotification(userId, {
            title,
            message,
            type: NotificationType.TICKET_RELATED_TICKET_ADDED,
            relatedEntityType: 'ticket',
            relatedEntityId: ticketId,
            actionUrl,
            metadata: {
              ticketId,
              actorId,
              channelId: ticket.channelId,
              conversationId: ticket.conversationId,
              relatedTicketTitle,
              relationType,
            },
          }, { sendDesktop: receiveDesktop, sendMobile: receiveMobile });
        }),
      );
    } catch (error) {
      logger.error('[NotificationService] Failed to send ticket related ticket added notification:', error);
    }
  }

  async sendTicketRelatedTicketRemovedNotification(
    ticketId: string,
    recipients: string[],
    relatedTicketTitle: string,
    relationType: string,
    actorId: string,
  ): Promise<void> {
    if (recipients.length === 0) return;

    try {
      const ticket = await prisma.ticket.findUnique({
        where: { id: ticketId },
        select: {
          id: true,
          xyneId: true,
          title: true,
          channelId: true,
          conversationId: true,
          workspaceId: true,
          channel: { select: { type: true } },
        },
      });
      if (!ticket) {
        logger.warn(`[NotificationService] Ticket not found: ${ticketId}`);
        return;
      }

      const actionUrl = buildTicketActionUrl(ticket, ticketId);

      const ticketDisplayId = ticket.xyneId || ticket.id;
      const title = 'Related Ticket Removed';
      const message = `Related ticket "${relatedTicketTitle}" (${relationType}) was unlinked from ticket '${ticketDisplayId}'`;

      await Promise.allSettled(
        recipients.map(async (userId) => {
          if (userId === actorId) return;

          const { desktopUsers, mobileUsers } = ticket.channelId
            ? await notificationFilterService.filterUsers([userId], ticket.channelId, false, 'mention', {
                notificationType: NotificationType.TICKET_RELATED_TICKET_REMOVED,
              })
            : await notificationFilterService.filterGlobalUsers([userId], NotificationType.TICKET_RELATED_TICKET_REMOVED, 'mention');

          const receiveDesktop = desktopUsers.includes(userId);
          const receiveMobile = mobileUsers.includes(userId);

          if (!receiveDesktop && !receiveMobile) return;

          await this.createNotification(userId, {
            title,
            message,
            type: NotificationType.TICKET_RELATED_TICKET_REMOVED,
            relatedEntityType: 'ticket',
            relatedEntityId: ticketId,
            actionUrl,
            metadata: {
              ticketId,
              actorId,
              channelId: ticket.channelId,
              conversationId: ticket.conversationId,
              relatedTicketTitle,
              relationType,
            },
          }, { sendDesktop: receiveDesktop, sendMobile: receiveMobile });
        }),
      );
    } catch (error) {
      logger.error('[NotificationService] Failed to send ticket related ticket removed notification:', error);
    }
  }

  /**
   * Silent prefetch push to the sender's own mobile devices so a message they sent
   * from another platform (web/desktop) warms the mobile cache before the app is
   * opened. Not fanned out to desktop/WebSocket (Zero already syncs those) and never
   * writes a DB `sessionNotification` row — this is purely a wake-up hint.
   *
   * Fires per message (once). Idempotent on the receiving device: if the sender's
   * mobile app also originated the message, Zero has already stored the row locally
   * and the prefetch is a no-op.
   *
   * Gated by env `LOTUS_OWN_MESSAGE_PREFETCH_ENABLED=true`. Kept off by default so
   * lotus can ship the client-side `prefetchOnly` handler first and reach adoption
   * before the backend starts sending these pushes. Older lotus builds have no
   * short-circuit and would draw a spurious "New message" banner with empty body
   * for the sender's own messages.
   */
  async sendOwnMessagePrefetchToMobile(
    senderId: string,
    data: NotificationData,
  ): Promise<void> {
    if (!appConfig.lotusOwnMessagePrefetchEnabled) return;
    try {
      const sessions = await fcmPushService.getActiveSessionsWithTokens(senderId);
      const mobileSessions = sessions.filter(
        s => s.platform === 'ios' || s.platform === 'android',
      );
      if (mobileSessions.length === 0) {
        logger.info('[NOTIFICATION-SERVICE] OWN-PREFETCH SKIPPED (no mobile sessions)', {
          senderId,
          type: data.type,
        });
        return;
      }

      await Promise.allSettled(
        mobileSessions.map(session =>
          realTimeNotificationService.queueMobilePush(senderId, session, {
            type: data.type,
            title: data.title,
            message: notificationEncryptionEnabled() ? ENCRYPTED_PREVIEW_PLACEHOLDER : data.message,
            actionUrl: data.actionUrl,
            relatedEntityType: data.relatedEntityType,
            relatedEntityId: data.relatedEntityId,
            metadata: data.metadata,
            prefetchOnly: true,
          }),
        ),
      );

      logger.info('[NOTIFICATION-SERVICE] OWN-PREFETCH QUEUED', {
        senderId,
        type: data.type,
        sessions: mobileSessions.length,
      });
    } catch (error) {
      logger.error('[NOTIFICATION-SERVICE] OWN-PREFETCH FAILED', {
        senderId,
        type: data.type,
        error,
      });
    }
  }
}

export const notificationService = new NotificationService();
