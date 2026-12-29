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
  // The drain's workspace comes from the job data and can differ from the group's (a stale queue entry):
  // drainGroupInScope then finds the group's real workspace and drains it there.
  return asSystem(tables, "auto-assign drain: crosses workspaces on purpose, the queued workspace may not be the group's", () =>
    inWorkspace(
      tables,
      'auto-assign drain: a background job assigns queued tickets for the workspace, not as any one member',
      { userId: 'assignment-drain', workspaceId, auditUserId: null },
      () => drainGroupInScope(userGroupId, opts),
    ),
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

export function readTicketForQueue(ticketId: string) {
  return asSystem(
    ['Ticket'],
    "auto-assign queue: the ticket gives its own workspace and score, and retries run with no workspace or another one's",
    async () => await db.ticket.findUnique({ where: { id: ticketId }, select: { priority: true, createdAt: true, workspaceId: true } }),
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
