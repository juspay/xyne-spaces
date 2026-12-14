import { ActivityType } from '@xyne/shared';
import { db } from '@/database/client';
import { asService, asSystem, rawQuery, transaction } from './base';
import { advisoryXactLock } from './lockServices';
import { countWeightedOpenLoad } from '@/utils/workloadUtils';
import { recordTicketTimelineEvent } from '@/services/ticketTimelineEventService';
import type { TicketPreviousValue } from '@/zero/side-effects/types';
import {
  WAITING_TICKET,
  drainGroupInScope,
  overflowsCap,
  type AutoAssignContext,
  type AutoAssignGroup,
  type DrainResult,
} from '@/services/assignmentDrainService';

export type QueuedTicketClaim =
  | { outcome: 'claimed'; userId: string; waitedMs: number; previousValue: TicketPreviousValue }
  | { outcome: 'gone' }
  | { outcome: 'no-candidate'; reason?: string }
  | { outcome: 'over-capacity'; userId: string };

export function findAutoAssignGroup(userGroupId: string): Promise<AutoAssignGroup | null> {
  return asSystem(
    ['UserGroup'],
    'auto-assign drain: a drain request names only the group, so its workspace is read here to open that scope',
    () =>
      db.userGroup.findUnique({
        where: { id: userGroupId },
        select: { id: true, workspaceId: true, isActive: true, maxWorkload: true, metadata: true },
      }),
  );
}

export function drainGroupAsService(
  group: AutoAssignGroup,
  opts: { maxClaims?: number; budgetMs?: number },
): Promise<DrainResult> {
  return asService(
    ['Ticket', 'TicketActivity', 'Message', 'SubTicket', 'UserWorkloadMapping', 'Activity'],
    'auto-assign drain: a background job assigns queued tickets for the workspace, not as any one member',
    'assignment-drain',
    group.workspaceId,
    () => drainGroupInScope(group, opts),
  );
}

export function claimQueuedTicket(
  ticketId: string,
  group: AutoAssignGroup,
  actorId: string,
  context: AutoAssignContext,
  queuedAt: number,
  userId: string,
): Promise<QueuedTicketClaim> {
  return transaction(
    ['Ticket', 'TicketActivity', 'Message', 'User', 'SubTicket'],
    'auto-assign drain: the per-group lock, the capacity recount, the claim and its timeline rows commit together',
    db,
    async (tx): Promise<QueuedTicketClaim> => {
      await rawQuery(['Ticket'], 'auto-assign drain: bound the wait for the per-group lock', () =>
        tx.$executeRaw`SET LOCAL lock_timeout = '5s'`,
      );
      await advisoryXactLock(tx, ['Ticket'], 'auto-assign drain: one claim per group at a time', `autoassign:${group.id}`);

      const ticket = await tx.ticket.findFirst({
        where: { ...WAITING_TICKET, id: ticketId, userGroupId: group.id },
        select: {
          id: true,
          workspaceId: true,
          boardId: true,
          projectId: true,
          channelId: true,
          conversationId: true,
          assignedTo: true,
          stageName: true,
          statusV2: true,
          priority: true,
          title: true,
          eta: true,
          userGroupId: true,
          createdBy: true,
          metadata: true,
        },
      });
      if (!ticket) return { outcome: 'gone' };

      let overLimit = false;
      if (group.maxWorkload !== null) {
        const loads = await countWeightedOpenLoad(tx, group.id, ticket.projectId, [userId]);
        if ((loads.get(userId) ?? 0) >= group.maxWorkload) {
          if (!overflowsCap(group, ticket.priority)) return { outcome: 'over-capacity', userId };
          overLimit = true;
        }
      }

      const now = new Date();
      const { count } = await tx.ticket.updateMany({
        where: { ...WAITING_TICKET, id: ticketId, userGroupId: group.id, priority: ticket.priority },
        data: { assignedTo: userId, updatedAt: now },
      });
      if (count === 0) return { outcome: 'gone' };

      const waitedMs = Math.max(0, now.getTime() - queuedAt);
      const [actor, assignee] = await Promise.all([
        tx.user.findUnique({ where: { id: actorId }, select: { name: true, displayName: true } }),
        tx.user.findUnique({ where: { id: userId }, select: { name: true, displayName: true } }),
      ]);
      await recordTicketTimelineEvent(
        {
          activity: {
            ticketId,
            workspaceId: ticket.workspaceId,
            channelId: ticket.channelId,
            updatedBy: actorId,
            activityType: ActivityType.ASSIGNED_TO,
            value: {
              field: 'assignedTo',
              oldValue: null,
              newValue: userId,
              reason: context.source,
              autoAssigned: true,
              waitedMs,
              ...(overLimit && { overLimit: true }),
            },
            timestamp: now,
          },
          message: ticket.conversationId
            ? {
                conversationId: ticket.conversationId,
                senderId: actorId,
                content: `${actor?.displayName || actor?.name || 'Auto-assign'} assigned to ${assignee?.displayName || assignee?.name || 'someone'}`,
                activityType: ActivityType.ASSIGNED_TO,
                workspaceId: ticket.workspaceId,
                createdAt: now,
              }
            : undefined,
        },
        tx,
      );
      await tx.subTicket.updateMany({ where: { mappedTicketId: ticketId }, data: { assignedTo: userId } });

      return {
        outcome: 'claimed',
        userId,
        waitedMs,
        previousValue: {
          assignedTo: ticket.assignedTo,
          stageName: ticket.stageName,
          statusV2: ticket.statusV2,
          priority: ticket.priority,
          title: ticket.title,
          description: null,
          eta: ticket.eta?.getTime() ?? null,
          boardId: ticket.boardId,
          userGroupId: ticket.userGroupId,
          createdBy: ticket.createdBy,
          channelId: ticket.channelId,
          metadata: ticket.metadata,
        },
      };
    },
    { maxWait: 10_000, timeout: 20_000 },
  );
}
