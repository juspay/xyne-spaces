import { inWorkspace } from '../base';
import { db } from '@/database/client';
import { currentWorkspaceScope, type WorkspaceScope } from '@/database/tenant/context';
import type { QueryContext } from '@/zero/acl/core/types';
import type { SideEffectJobsAccumulator } from '@/zero/side-effects/types';
import { NotificationDeliveryMethod } from '@xyne/shared';
import type { UnreadableString } from '@xyne/spec';

/** Relocated from zero/side-effects/tables/messages-handler.ts (thread-broadcast mention gate). */
export function findSenderThreadBroadcastPreference(senderId: string) {
  return inWorkspace(
    ['UserPreference'],
    'keyed on the sender rather than the ambient user, so it runs above the caller\'s own scope',
    currentWorkspaceScope(),
    async () =>
      await db.userPreference.findUnique({
        where: { userId: senderId },
        select: { allowThreadBroadcastMentions: true },
      }),
  );
}

/**
 * Relocated from zero/side-effects/tables/messages-handler.ts (Bitbucket, call, external and
 * internal link previews): writes the resolved preview onto the message row.
 */
export function writeMessageLinkPreview(messageId: string, md: string | UnreadableString) {
  return inWorkspace(
    ['Message'],
    'the message may have been posted by a bot rather than the ambient user, so the preview write runs above the caller\'s own scope',
    currentWorkspaceScope(),
    async () =>
      await db.message.update({
        where: { messageId },
        data: { link_preview_md: md },
      }),
  );
}

/** Relocated from zero/side-effects/tables/messages-handler.ts (Xyne call link preview). */
export function findCallForLinkPreview(externalId: string) {
  return inWorkspace(
    ['Call'],
    'a call link in a message may point at a call the poster is not a participant of',
    currentWorkspaceScope(),
    async () =>
      await db.call.findUnique({
        where: { externalId },
        select: { externalId: true, callType: true },
      }),
  );
}

/** Relocated from zero/side-effects/tables/messages-handler.ts (message edit/delete mobile sync). */
export function findMessageMobileNotificationRecipients(messageId: string) {
  return inWorkspace(
    ['Notification'],
    'every recipient notified about the message, not just the editor; notifications are otherwise scoped to their own owner',
    currentWorkspaceScope(),
    async () =>
      await db.notification.findMany({
        where: {
          relatedEntityType: 'message',
          relatedEntityId: messageId,
          deliveryMethods: {
            hasSome: [NotificationDeliveryMethod.IOS, NotificationDeliveryMethod.ANDROID],
          },
        },
        select: { userId: true },
        distinct: ['userId'],
      }),
  );
}

/** Relocated from zero/side-effects/tables/mention-delivery.ts: mention activities already delivered. */
export function findDeliveredMentionActivities(messageId: string, candidateUserIds: string[]) {
  return inWorkspace(
    ['Activity'],
    'checks other users\' mention activities for the message, so it runs above the caller\'s own scope',
    currentWorkspaceScope(),
    async () =>
      await db.activity.findMany({
        where: {
          messageId,
          userId: { in: candidateUserIds },
          actorAction: { in: ['mentioned_user', 'group_mention'] },
        },
        select: { userId: true },
      }),
  );
}

/** Relocated from zero/side-effects/tables/tickets-handler.ts: subscribed participants of a ticket's conversation. */
export function findSubscribedConversationParticipants(conversationId: string) {
  return inWorkspace(
    ['ConversationParticipant'],
    'fans out to every subscriber, so it runs above the caller\'s own scope',
    currentWorkspaceScope(),
    async () =>
      await db.conversationParticipant.findMany({
        where: {
          conversationId,
          isSubscribed: true,
        },
        select: { userId: true },
      }),
  );
}

/**
 * Relocated from zero/utils/unreadCountUtlis.ts. Recomputes every recipient's unread count for the
 * channel, so it reads and writes other users' rows.
 */
export function recomputeChannelUnreadCounts(
  channelId: string,
  isDMChannel: boolean,
  channelParticipants: Array<{ userId: string }>,
  senderId?: string,
): Promise<void> {
  return inWorkspace(
    ['ChannelStats', 'ChannelUserStatus', 'Conversation', 'Activity'],
    'recomputes every recipient\'s unread count, so it reads and writes other users\' rows',
    currentWorkspaceScope(),
    async () => {
      const recipientIds = senderId ? channelParticipants.map(p => p.userId).filter(id => id !== senderId) : channelParticipants.map(p => p.userId);
      const channelStats = await db.channelStats.findUnique({
        where: { channelId },
        select: { lastActivityAt: true }
      });
      if (recipientIds.length === 0 || !channelStats?.lastActivityAt) return;

      const statuses = await db.channelUserStatus.findMany({
        where: { channelId, userId: { in: recipientIds }, isDeleted: false },
        select: { userId: true, lastViewedAt: true, unreadCount: true }
      });

      if (isDMChannel) {
        await Promise.all(
          statuses.map(async (status) => {
            if (!status.lastViewedAt || channelStats?.lastActivityAt > status.lastViewedAt) {
              const whereClause: { channelId: string; createdAt?: { gt: Date } } = {
                channelId
              };
              if (status.lastViewedAt) {
                whereClause.createdAt = { gt: status.lastViewedAt };
              }
              const unreadCount = await db.conversation.count({
                where: whereClause
              });
              if (unreadCount !== status.unreadCount) {
                await db.channelUserStatus.update({
                  where: { channelId_userId: { channelId, userId: status.userId } },
                  data: { unreadCount, updatedAt: new Date() }
                });
              }
            }
          })
        );
      } else {
        await Promise.all(
          statuses.map(async (status) => {
            const activities = await db.activity.findMany({
              where: {
                userId: status.userId,
                channelId,
                isRead: false,
                actionSource: 'message',
                actorAction: { not: 'added_v2' },
              },
              select: {
                id: true,
                actionSourceId: true
              }
            });

            const messageIds = activities.map(a => a.actionSourceId);

            let unreadActivitiesCount = 0;
            if (messageIds.length > 0) {
              for (const messageId of messageIds) {
                const conversation = await db.conversation.findFirst({
                  where: { initialMessageId: messageId },
                  select: { conversationId: true }
                });
                if (conversation) {
                  unreadActivitiesCount++;
                }
              }
            }

            if (unreadActivitiesCount !== status.unreadCount) {
              await db.channelUserStatus.update({
                where: { channelId_userId: { channelId, userId: status.userId } },
                data: { unreadCount: unreadActivitiesCount, updatedAt: new Date() }
              });
            }
          })
        );
      }
    },
  );
}

/**
 * A Zero mutation's side effects, run in the mutating user's workspace. The Zero server has no
 * tenantScopeMiddleware and the handlers write through Prisma `db.*`, so this opens the scope that
 * filters and stamps workspaceId on every side-effect read and write. Loaded lazily: the side-effect
 * handlers import this file.
 */
export async function processSideEffectJobsInWorkspace(
  scope: WorkspaceScope,
  jobs: SideEffectJobsAccumulator,
  context: QueryContext,
): Promise<void> {
  const { processSideEffectJobs } = await import('@/zero/side-effects/processor');
  return inWorkspace([], "Zero mutation side effects, in the mutating user's workspace", scope, async () =>
    processSideEffectJobs(jobs, context),
  );
}
