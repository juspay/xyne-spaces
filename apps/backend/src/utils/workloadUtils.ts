import { DatabaseClient } from '@/database/client';
import type { DbOrTx } from '@/database/db';
import { TicketStatusV2 } from '@xyne/shared';
import { findWorkloadMappingsForUsers, upsertUserWorkloadMapping } from '@/bypassAcl/workspace/utils';
import { logger } from './logger';

const db = DatabaseClient.getInstance();

/**
 * Collect every unique roleId configured in `metadata.assignmentRoles` across
 * all boards in the given project. Returns an empty array if no board has the
 * config set.
 */
async function getProjectAssignmentRoleIds(projectId: string): Promise<string[]> {
  const boards = await db.board.findMany({
    where: { projectId },
    select: { metadata: true },
  });
  const roleIds = new Set<string>();
  for (const board of boards) {
    const metadata = board.metadata as { assignmentRoles?: Array<{ roleId: string }> } | null;
    if (Array.isArray(metadata?.assignmentRoles)) {
      for (const slot of metadata!.assignmentRoles!) {
        if (slot?.roleId) roleIds.add(slot.roleId);
      }
    }
  }
  return Array.from(roleIds);
}

/**
 * Sync UserWorkloadMapping for a specific user on a specific board.
 *
 * A ticket counts toward the user's workload on this board if:
 *   - it is directly assigned to the user (ticket.assignedTo === userId), OR
 *   - the user is the person in one of its role slots (TicketAssignment.userId)
 *     for a roleId in `metadata.assignmentRoles` of any board in the same
 *     project as this board.
 * activeTasks further restricts to statusV2 IN (TODO, STARTED).
 */
export async function syncUserWorkload(
  userId: string,
  userGroupId: string,
  boardId: string,
  createdBy: string,
): Promise<void> {
  await syncWorkloadForUsers([userId], userGroupId, boardId, createdBy);
}

/**
 * Bulk form of {@link syncUserWorkload} and the single implementation of the
 * workload counting rules — the single-user function delegates here.
 *
 * A ticket counts toward a user's workload on this board when it is directly
 * assigned to them, or when they are the person in one of its role slots
 * (TicketAssignment.userId) for a role configured in `metadata.assignmentRoles`
 * of any board in the project. `activeTasks` further restricts to
 * statusV2 IN (TODO, STARTED).
 *
 * A role slot counts only for the person in it, not for everyone who holds the
 * role. Counted for every holder, each QA member would carry every QA ticket on
 * the board, so the scorer could not tell who actually holds the QA work and
 * picking the least-loaded QA member for a slot would balance nothing.
 *
 * Archived tickets never count. Archiving hides a ticket from the desk without closing
 * it, after which nobody can work it, close it, or hand it off (the reassignment queue
 * skips archived tickets too). Counted, an archived open ticket stays on its assignee's
 * load forever and keeps them scored as busier than they are.
 *
 * Query count is fixed regardless of pool size, and the directly-assigned counts are
 * aggregated by the database rather than transferred row by row — this runs on the
 * assignment hot path, so the volume it reads must not scale with board history.
 * Rows whose counts did not change are left untouched, and a candidate with no work
 * gets no row at all, so a refresh over a settled pool writes nothing.
 */
export async function syncWorkloadForUsers(
  userIds: string[],
  userGroupId: string,
  boardId: string,
  createdBy: string,
): Promise<void> {
  const uniqueUserIds = Array.from(new Set(userIds.filter(Boolean)));
  if (uniqueUserIds.length === 0) return;

  const board = await db.board.findUnique({
    where: { id: boardId },
    select: { projectId: true, workspaceId: true },
  });
  if (!board) {
    logger.warn(`[Workload Sync] Board ${boardId} not found; skipping workload sync`);
    return;
  }

  // Nothing here depends on anything else here, so it all goes in one round trip.
  // Only the role-assignment read below needs a result from it.
  //
  // The directly-assigned side is counted by the database, not in Node. This runs on
  // the assignment hot path (every evaluate* call refreshes its candidate pool), so
  // materialising a board's whole ticket set here would put an unbounded transfer in
  // front of every ticket creation.
  const [projectAssignmentRoleIds, directCounts, existingRows] = await Promise.all([
    getProjectAssignmentRoleIds(board.projectId),
    db.ticket.groupBy({
      by: ['assignedTo', 'statusV2'],
      where: { boardId, userGroupId, isArchived: false, assignedTo: { in: uniqueUserIds } },
      _count: { _all: true },
    }),
    findWorkloadMappingsForUsers(userGroupId, boardId, uniqueUserIds),
  ]);

  const isActiveStatus = (statusV2: string): boolean =>
    statusV2 === TicketStatusV2.TODO || statusV2 === TicketStatusV2.STARTED;

  type Counts = { activeTasks: number; totalTasks: number };
  const countsByUserId = new Map<string, Counts>(
    uniqueUserIds.map(id => [id, { activeTasks: 0, totalTasks: 0 }]),
  );
  for (const row of directCounts) {
    if (!row.assignedTo) continue;
    const counts = countsByUserId.get(row.assignedTo);
    if (!counts) continue;
    const n = row._count._all;
    counts.totalTasks += n;
    if (isActiveStatus(row.statusV2)) counts.activeTasks += n;
  }

  // Role-slot tickets are added on top, each for the person named in the slot. Scoped
  // to this board through the relation filter and to these users through the slot's
  // userId, so the scan stays proportional to their slots rather than to every
  // role-assigned ticket on the board.
  if (projectAssignmentRoleIds.length > 0) {
    const slotAssignments = await db.ticketAssignment.findMany({
      where: {
        userId: { in: uniqueUserIds },
        roleId: { in: projectAssignmentRoleIds },
        ticket: { boardId, userGroupId, isArchived: false },
      },
      select: { ticketId: true, userId: true },
    });

    if (slotAssignments.length > 0) {
      const slotTickets = await db.ticket.findMany({
        where: { id: { in: Array.from(new Set(slotAssignments.map(a => a.ticketId))) } },
        select: { id: true, assignedTo: true, statusV2: true },
      });
      const slotTicketById = new Map(slotTickets.map(t => [t.id, t]));

      // One person can fill more than one slot on the same ticket; it still counts once.
      const counted = new Set<string>();
      for (const { ticketId, userId } of slotAssignments) {
        if (!userId) continue;
        const ticket = slotTicketById.get(ticketId);
        // Already counted on the directly-assigned side, so it must not be added twice.
        if (!ticket || ticket.assignedTo === userId) continue;
        const key = `${userId}#${ticketId}`;
        if (counted.has(key)) continue;
        counted.add(key);
        const counts = countsByUserId.get(userId);
        if (!counts) continue;
        counts.totalTasks += 1;
        if (isActiveStatus(ticket.statusV2)) counts.activeTasks += 1;
      }
    }
  }

  const existingByUserId = new Map(existingRows.map(row => [row.userId, row]));

  const changed: Array<{ userId: string; activeTasks: number; totalTasks: number }> = [];
  for (const userId of uniqueUserIds) {
    const { activeTasks, totalTasks } = countsByUserId.get(userId)!;
    const existing = existingByUserId.get(userId);

    if (existing) {
      if (existing.activeTasks === activeTasks && existing.totalTasks === totalTasks) continue;
    } else if (activeTasks === 0 && totalTasks === 0) {
      // Never create an empty row. Beyond saving a pointless write and Zero poke, the
      // absence of a row is load-bearing: resolveStartOffsets treats "has no workload
      // row" as "new to this group" and gives that member a starting offset so they
      // are not flooded to catch up with established peers. Creating 0/0 rows for
      // every candidate at evaluation time would erase that signal permanently.
      continue;
    }

    changed.push({ userId, activeTasks, totalTasks });
  }

  // One row per user, each on its own composite key, so the writes are
  // independent and go out together rather than one round trip at a time.
  // Every workspace-scoped write opens its own AsyncLocalStorage scope, so
  // running them concurrently does not let one scope leak into another.
  await Promise.all(
    changed.map(({ userId, activeTasks, totalTasks }) =>
      // Writes the row of the assignee rather than the caller, so it runs above the caller's own scope.
      upsertUserWorkloadMapping({
        userId,
        userGroupId,
        boardId,
        workspaceId: board.workspaceId,
        activeTasks,
        totalTasks,
        createdBy,
      }),
    ),
  );
}

export async function countWeightedOpenLoad(
  client: DbOrTx,
  userGroupId: string,
  projectId: string,
  userIds: string[],
): Promise<Map<string, number>> {
  const uniqueUserIds = Array.from(new Set(userIds.filter(Boolean)));
  const loads = new Map<string, number>(uniqueUserIds.map(id => [id, 0]));
  if (uniqueUserIds.length === 0) return loads;

  const openTicket = {
    userGroupId,
    projectId,
    isArchived: false,
    statusV2: { in: [TicketStatusV2.TODO, TicketStatusV2.STARTED] },
  };

  const [projectAssignmentRoleIds, boardScores, directCounts] = await Promise.all([
    getProjectAssignmentRoleIds(projectId),
    client.boardComplexityScore.findMany({
      where: { userGroupId },
      select: { boardId: true, weight: true },
    }),
    client.ticket.groupBy({
      by: ['assignedTo', 'boardId'],
      where: { ...openTicket, assignedTo: { in: uniqueUserIds } },
      _count: { _all: true },
    }),
  ]);

  const weightByBoardId = new Map(boardScores.map(score => [score.boardId, score.weight]));
  const addLoad = (userId: string, boardId: string, tickets: number) =>
    loads.set(userId, (loads.get(userId) ?? 0) + tickets * (weightByBoardId.get(boardId) || 1));

  for (const row of directCounts) {
    if (row.assignedTo) addLoad(row.assignedTo, row.boardId, row._count._all);
  }

  if (projectAssignmentRoleIds.length > 0) {
    const slotAssignments = await client.ticketAssignment.findMany({
      where: {
        userId: { in: uniqueUserIds },
        roleId: { in: projectAssignmentRoleIds },
        ticket: openTicket,
      },
      select: { ticketId: true, userId: true, ticket: { select: { assignedTo: true, boardId: true } } },
    });
    const counted = new Set<string>();
    for (const { ticketId, userId, ticket } of slotAssignments) {
      if (!userId || ticket.assignedTo === userId) continue;
      const key = `${userId}#${ticketId}`;
      if (counted.has(key)) continue;
      counted.add(key);
      addLoad(userId, ticket.boardId, 1);
    }
  }

  return loads;
}

/**
 * Refresh everyone a ticket counts toward on its board: the direct assignee and the
 * people in its role slots. Use it when a change moves all of their counts at once
 * (archiving or restoring the ticket, or a status change into or out of
 * TODO/STARTED); refreshing the assignee alone leaves the slot holders stale.
 */
export async function syncWorkloadForTicket(
  ticket: {
    id: string;
    assignedTo?: string | null;
    userGroupId?: string | null;
    boardId?: string | null;
  },
  updatedBy: string,
): Promise<void> {
  if (!ticket.userGroupId || !ticket.boardId) return;
  const slots = await db.ticketAssignment.findMany({
    where: { ticketId: ticket.id, userId: { not: null } },
    select: { userId: true },
  });
  const userIds = [ticket.assignedTo, ...slots.map(slot => slot.userId)].filter(
    (id): id is string => Boolean(id),
  );
  await syncWorkloadForUsers(userIds, ticket.userGroupId, ticket.boardId, updatedBy);
}

/**
 * Sync workload for a user across all boards in a user group
 * Useful when reassigning tickets or bulk updates
 */
export async function syncUserWorkloadAllBoards(
  userId: string,
  userGroupId: string,
  createdBy: string
): Promise<void> {
  // Get all boards this user has tickets on
  const tickets = await db.ticket.findMany({
    where: {
      assignedTo: userId,
      userGroupId: userGroupId,
    },
    select: {
      boardId: true,
    },
    distinct: ['boardId'],
  });

  const boardIds = tickets.map((t: any) => t.boardId);
  if (boardIds.length === 0) return;

  // Sync workload for each board
  for (const boardId of boardIds) {
    await syncUserWorkload(userId, userGroupId, boardId, createdBy);
  }
}

/**
 * Handle ticket assignment/reassignment change
 * Syncs workload for both old and new assignees
 *
 * Both sides go through one bulk sync rather than a call each. The reassignment
 * queue invokes this once per ticket across a departing member's whole backlog, so
 * a second pass here doubled the per-ticket query cost for no benefit.
 */
export async function handleTicketAssignmentChange(
  newAssignedTo: string | null,
  oldAssignedTo: string | null,
  userGroupId: string,
  boardId: string,
  updatedBy: string
): Promise<void> {
  if (oldAssignedTo === newAssignedTo) return;

  const affectedUserIds = [oldAssignedTo, newAssignedTo].filter(
    (id): id is string => Boolean(id),
  );
  if (affectedUserIds.length === 0) return;

  try {
    await syncWorkloadForUsers(affectedUserIds, userGroupId, boardId, updatedBy);
    logger.info(`[Workload Sync] Updated workload for ${affectedUserIds.join(', ')}`);
  } catch (error) {
    logger.error(`[Workload Sync] Error syncing workload after assignment change:`, error);
  }
}

/**
 * Handle ticket status change
 * Syncs workload for the assigned user (activeTasks count changes)
 */
export async function handleTicketStatusChange(
  assignedTo: string | null,
  userGroupId: string,
  boardId: string,
  updatedBy: string
): Promise<void> {
  if (!assignedTo) {
    return; // No one to sync workload for
  }

  try {
    await syncUserWorkload(assignedTo, userGroupId, boardId, updatedBy);
    logger.info(`[Workload Sync] Updated workload after status change for user ${assignedTo}`);
  } catch (error) {
    logger.error(`[Workload Sync] Error syncing workload after status change:`, error);
  }
}
