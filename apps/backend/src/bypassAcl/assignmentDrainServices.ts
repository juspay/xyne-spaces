import { db } from '@/database/client';
import { asSystem, inWorkspace, rawQuery, transaction, type TableName } from './base';
import { advisoryXactLock } from './lockServices';
import { forEachWorkspace } from './tenantUtils';
import {
  claimLockedTicket,
  drainGroupInScope,
  rebuildWorkspaceQueueInScope,
  type AutoAssignContext,
  type AutoAssignGroup,
  type DrainResult,
  type QueuedTicketClaim,
} from '@/services/assignmentDrainService';

export function drainGroupInWorkspace(
  userGroupId: string,
  workspaceId: string,
  opts: { maxClaims?: number; budgetMs?: number },
): Promise<DrainResult> {
  const tables: TableName[] = ['UserGroup', 'Ticket', 'TicketActivity', 'Message', 'SubTicket', 'UserWorkloadMapping', 'Activity'];
  // A stale queue entry can name another workspace than the group's: drainGroupInScope then finds nothing,
  // saves the group's real workspace and queues the drain there (the safety net does the same every minute).
  return inWorkspace(
    tables,
    'auto-assign drain: a background job assigns queued tickets for the workspace, not as any one member',
    { userId: 'assignment-drain', workspaceId, auditUserId: null },
    () => drainGroupInScope(userGroupId, opts),
  );
}

export async function findGroupWorkspaceId(userGroupId: string): Promise<string | null> {
  const group = await asSystem(
    ['UserGroup'],
    "auto-assign drain: a queued group was not found in the drain's workspace, so read which workspace it really belongs to",
    async () => await db.userGroup.findUnique({ where: { id: userGroupId }, select: { workspaceId: true } }),
  );
  return group?.workspaceId ?? null;
}

/** The ticket's queue score fields. The workspace is passed in: an in-process retry runs with none, or another ticket's. */
export function readTicketForQueue(ticketId: string, workspaceId: string) {
  return inWorkspace(
    ['Ticket'],
    'auto-assign queue: the ticket gives its place in the queue, whoever queued it',
    { userId: 'assignment-queue', workspaceId, auditUserId: null },
    async () => await db.ticket.findUnique({ where: { id: ticketId }, select: { priority: true, createdAt: true } }),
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
      return claimLockedTicket(tx, ticketId, group, actorId, context, queuedAt, userId);
    },
    { maxWait: 10_000, timeout: 20_000 },
  );
}

/**
 * Auto-assign rebuild: the queue keys are gone from Redis, so each workspace's waiting tickets are
 * put back from the database, one workspace at a time as the drain service. A workspace that fails
 * is logged and left out of the result, so the caller can tell the rebuild was partial.
 */
export function rebuildAutoAssignQueueInEveryWorkspace(since: Date, context: string): Promise<number[]> {
  return forEachWorkspace(
    ['Ticket', 'Board'],
    'auto-assign rebuild: the queue keys are gone from Redis, so waiting tickets are put back from the database',
    'assignment-drain',
    async (workspaceId) => await rebuildWorkspaceQueueInScope(workspaceId, since, context),
  );
}
