import { ActivityClassification } from '@xyne/shared';
import { currentWorkspaceScope } from '@/database/tenant/context';
import type { Db } from '@/database/db';
import type { ActivityService } from '@/services/activity/activityService';
import { logger } from '@/utils/logger';
import { inWorkspace } from '../base';

/** Deletes the activities raised by one source row, for every recipient, not only the caller's own. */
export function deleteActivitiesBySourceInWorkspace(
  prisma: Db,
  actionSource: string,
  actionSourceId: string,
): Promise<void> {
  return inWorkspace(
    ['Activity'],
    "source removed: delete every recipient's activity for it, not only the caller's",
    currentWorkspaceScope(),
    async () => {
      await prisma.activity.deleteMany({
        where: {
          actionSource,
          actionSourceId,
        },
      });
    },
  );
}

/** Deletes the activities raised by several source rows, for every recipient, not only the caller's own. */
export function deleteActivitiesBySourceIdsInWorkspace(
  prisma: Db,
  actionSource: string,
  actionSourceIds: string[],
): Promise<void> {
  return inWorkspace(
    ['Activity'],
    "sources removed: delete every recipient's activity for them, not only the caller's",
    currentWorkspaceScope(),
    async () => {
      if (actionSourceIds.length === 0) return;

      await prisma.activity.deleteMany({
        where: {
          actionSource,
          actionSourceId: { in: actionSourceIds },
        },
      });
    },
  );
}

/**
 * Upsert a reply activity (V2) for the recipient of a thread reply: the row belongs to the
 * recipient, not the replying caller, so it is read and written in workspace scope.
 * `self` supplies the service's workspace/cutoff/owner resolvers.
 */
export function upsertReplyActivityV2InWorkspace(
  self: ActivityService,
  prisma: Db,
  params: {
    conversationId: string;
    parentMessageId: string;
    channelId: string;
    workspaceId?: string;
    actorId: string;
    recipientUserId: string;
    latestReplyMessageId: string;
  },
): Promise<'created' | 'updated'> {
  return inWorkspace(
    ['Activity', 'Conversation', 'Channel'],
    "thread reply: the activity row belongs to the recipient, not the replying caller",
    currentWorkspaceScope(),
    async () => {
      const {
        conversationId,
        channelId,
        workspaceId,
        actorId,
        recipientUserId,
        latestReplyMessageId,
      } = params;

      const existingActivity = await prisma.activity.findFirst({
        where: {
          userId: recipientUserId,
          conversationId,
          actorAction: 'replied_v2',
          actionSource: 'message',
        },
      });

      if (existingActivity) {
        const conversationSeenCutoffAt =
          existingActivity.conversationSeenCutoffAt ??
          (await self.getConversationSeenCutoffAtForConversation(conversationId, channelId));
        // Reused for every reply in the thread, so a row written without an owner gets it here.
        const owned =
          existingActivity.canvasId || existingActivity.trackId || existingActivity.ticketId
            ? {}
            : await self.sdlcOwner({ channelId, conversationId });

        await prisma.activity.update({
          where: { id: existingActivity.id },
          data: {
            actorId: actorId,
            isRead: false,
            messageId: latestReplyMessageId,
            actionSourceId: latestReplyMessageId,
            updatedAt: new Date(), // intentional: re-surface in the feed
            ...(conversationSeenCutoffAt ? { conversationSeenCutoffAt } : {}),
            ...owned,
          },
        });

        logger.info('[ActivityService] Updated existing reply activity (v2)', {
          activityId: existingActivity.id,
          conversationId,
          newActorId: actorId,
        });

        return 'updated';
      }

      const conversationSeenCutoffAt = await self.getConversationSeenCutoffAtForConversation(
        conversationId,
        channelId,
      );

      const resolvedWorkspaceId = await self.resolveWorkspaceId({ workspaceId, channelId });
      const owned = await self.sdlcOwner({ channelId, conversationId });
      await prisma.activity.create({
        data: {
          userId: recipientUserId,
          workspaceId: resolvedWorkspaceId,
          actorAction: 'replied_v2',
          actionSource: 'message',
          actionSourceId: latestReplyMessageId,
          messageId: latestReplyMessageId,
          conversationId,
          ...(owned.canvasId ? { canvasId: owned.canvasId } : {}),
          ...(owned.trackId ? { trackId: owned.trackId } : {}),
          ...(owned.ticketId ? { ticketId: owned.ticketId } : {}),
          channelId: channelId,
          actorId: actorId,
          isRead: false,
          isThreadActivity: true,
          classification: ActivityClassification.FYI,
          ...(conversationSeenCutoffAt ? { conversationSeenCutoffAt } : {}),
        },
      });

      logger.info('[ActivityService] Created new reply activity (v2)', {
        conversationId,
        actorId,
      });

      return 'created';
    },
  );
}
