import { DatabaseClient } from '@/database/client';
import { UserStatus, NotificationStatus } from '@xyne/shared';
import { asSystem } from './base';

const prisma = DatabaseClient.getInstance();

/**
 * Relocated from services/notificationService.ts's getWorkspaceNotificationCounts. Spans the
 * caller's own identities across workspaces.
 */
/**
 * Read fallback for a push job queued before it carried the recipient's workspace: such a job
 * holds only the recipient's user id, so their workspace is read as system. New jobs are stamped
 * at enqueue (notificationProducer.queueMobilePush). Delete once those old jobs have drained.
 */
export function legacyPushRecipientWorkspace(userId: string): Promise<string | null> {
  return asSystem(
    ['User'],
    'legacy push job carries only the recipient user id; their workspace read before any scope opens',
    async () => (await prisma.user.findUnique({ where: { id: userId }, select: { workspaceId: true } }))?.workspaceId ?? null,
  );
}

export function getWorkspaceNotificationCountsQuery(memberId: string): Promise<
  Array<{
    workspaceId: string;
    userId: string;
    count: number;
  }>
> {
  return asSystem(
    ['User', 'Notification'],
    'spans the caller\'s own identities across every workspace they belong to',
    async () => {
      // Step 1: Get all active users for this member across workspaces
      const users = await prisma.user.findMany({
        where: {
          orgMemberId: memberId,
          leftAt: null,
          status: UserStatus.ACTIVE,
        },
        select: {
          id: true,
          workspaceId: true,
        },
      });

      if (users.length === 0) {
        return [];
      }

      const userIds = users.map(u => u.id);

      // Step 2: Count unread+delivered notifications per user
      const notificationCounts = await prisma.notification.groupBy({
        by: ['userId'],
        where: {
          userId: { in: userIds },
          status: { in: [NotificationStatus.UNREAD, NotificationStatus.DELIVERED] },
          readAt: null,
          dismissedAt: null,
        },
        _count: {
          id: true,
        },
      });

      // Build a map: userId -> count
      const countMap = new Map<string, number>();
      for (const nc of notificationCounts) {
        countMap.set(nc.userId, nc._count.id);
      }

      // Step 3: Merge users with their counts
      return users.map(u => ({
        workspaceId: u.workspaceId,
        userId: u.id,
        count: countMap.get(u.id) ?? 0,
      }));
    },
  );
}
