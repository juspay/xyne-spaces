import { OrgRole } from '@xyne/shared';
import type { UnreadableString } from '@xyne/spec';
import { db } from '@/database/client';
import { repositories } from '@/database/repositories';
import { currentWorkspaceScope } from '@/database/tenant/context';
import { inWorkspace } from '../base';

/**
 * The app's own bot org membership for `email`, created when missing (idempotent — survives prior
 * manual cleanup). Resolves the app's bot membership, not the installer's.
 */
export function findOrCreateAppBotOrgMember(email: string, orgId: string): Promise<{ memberId: string }> {
  return inWorkspace(
    ['OrgMember'],
    "resolves the app's own bot membership, not the installer's",
    currentWorkspaceScope(),
    async () => {
      const existing = await db.orgMember.findUnique({ where: { email }, select: { memberId: true } });
      if (existing) return existing;
      return db.orgMember.create({
        data: { email, orgId, role: OrgRole.MEMBER },
        select: { memberId: true },
      });
    },
  );
}

/** Rewrite an app action message's content; the bot's own message, which the acting user did not author. */
export function rewriteAppActionMessageContent(messageId: string, content: UnreadableString) {
  return inWorkspace(
    ['Message'],
    "rewrites the bot's own message, which the acting user did not author",
    currentWorkspaceScope(),
    async () =>
      db.message.update({
        where: { messageId },
        data: { content, edited: true },
      }),
  );
}

/** Workload rows of the candidates about to be scored, for every member of the group. */
export function findCandidateWorkloadMappings(userGroupId: string, userIds: string[]) {
  return inWorkspace(
    ['UserWorkloadMapping'],
    "scores every candidate's workload, not only rows the caller can see",
    currentWorkspaceScope(),
    async () =>
      repositories.userWorkloadMapping.findMany({
        where: { userGroupId, userId: { in: userIds } },
      }),
  );
}

/**
 * ASSIGNED_TO activities and directly-assigned tickets of a board's group since `since`, for the
 * group's assignment share. `openFilter` narrows both to still-open tickets.
 */
export function findRecentAssignmentRows(
  boardId: string,
  userGroupId: string,
  userIds: string[],
  since: Date,
  openFilter: false | { statusV2: { in: string[] }; isArchived: boolean },
) {
  const scope = currentWorkspaceScope();
  const reason = "counts every group member's recent assignments, not only tickets the caller can see";
  return Promise.all([
    inWorkspace(['TicketActivity', 'Ticket'], reason, scope, async () =>
      db.ticketActivity.findMany({
        where: {
          activityType: 'ASSIGNED_TO',
          timestamp: { gte: since },
          ticket: {
            boardId,
            userGroupId,
            ...openFilter,
          },
        },
        select: { ticketId: true, value: true },
      }),
    ),
    inWorkspace(['Ticket'], reason, scope, async () =>
      db.ticket.findMany({
        where: {
          boardId,
          userGroupId,
          createdAt: { gte: since },
          assignedTo: { in: userIds },
          ...openFilter,
        },
        select: { id: true, assignedTo: true },
      }),
    ),
  ]);
}

/** Flip a group member's on-call flag; it is every member's flag, so above the caller's own scope. */
export function setUserAssignmentOnCall(assignmentStateId: string, onCall: boolean) {
  return inWorkspace(
    ['UserAssignmentState'],
    'flips the on-call flag for every member of the group, above the caller\'s own scope',
    currentWorkspaceScope(),
    async () =>
      db.userAssignmentState.update({
        where: { id: assignmentStateId },
        data: { onCall },
      }),
  );
}

/**
 * These users' directly-assigned, unarchived tickets on the board's group, counted by status: a
 * workload is the assignee's count of every such ticket, not only the ones the caller can see
 * (a person, or an automation run held to its author's reach).
 */
export function countAssignedTicketsByStatus(boardId: string, userGroupId: string, userIds: string[]) {
  return inWorkspace(
    ['Ticket'],
    "counts every ticket of the assignee for its workload, not only tickets the caller can see",
    currentWorkspaceScope(),
    async () =>
      db.ticket.groupBy({
        by: ['assignedTo', 'statusV2'],
        where: { boardId, userGroupId, isArchived: false, assignedTo: { in: userIds } },
        _count: { _all: true },
      }),
  );
}

/**
 * These users' role-slot tickets on the board's group (unarchived), with each ticket's assignee and
 * status, for the same workload count.
 */
export function findRoleSlotTicketsForWorkload(
  boardId: string,
  userGroupId: string,
  userIds: string[],
  roleIds: string[],
) {
  return inWorkspace(
    ['TicketAssignment', 'Ticket'],
    "counts every role-slot ticket of the assignee for its workload, not only tickets the caller can see",
    currentWorkspaceScope(),
    async () => {
      const slotAssignments = await db.ticketAssignment.findMany({
        where: {
          userId: { in: userIds },
          roleId: { in: roleIds },
          ticket: { boardId, userGroupId, isArchived: false },
        },
        select: { ticketId: true, userId: true },
      });
      const slotTickets =
        slotAssignments.length === 0
          ? []
          : await db.ticket.findMany({
              where: { id: { in: Array.from(new Set(slotAssignments.map(a => a.ticketId))) } },
              select: { id: true, assignedTo: true, statusV2: true },
            });
      return { slotAssignments, slotTickets };
    },
  );
}

/** Existing workload rows of these users on the board's group. */
export function findWorkloadMappingsForUsers(userGroupId: string, boardId: string, userIds: string[]) {
  return inWorkspace(
    ['UserWorkloadMapping'],
    "reads every assignee's workload row, not only the caller's",
    currentWorkspaceScope(),
    async () =>
      db.userWorkloadMapping.findMany({
        where: { userGroupId, boardId, userId: { in: userIds } },
      }),
  );
}

/** Upsert one assignee's workload row: the assignee's rather than the caller's, so above the caller's own scope. */
export function upsertUserWorkloadMapping(row: {
  userId: string;
  userGroupId: string;
  boardId: string;
  workspaceId: string;
  activeTasks: number;
  totalTasks: number;
  createdBy: string;
}) {
  const { userId, userGroupId, boardId, workspaceId, activeTasks, totalTasks, createdBy } = row;
  return inWorkspace(
    ['UserWorkloadMapping'],
    "writes the row of the assignee rather than the caller, above the caller's own scope",
    currentWorkspaceScope(),
    async () =>
      db.userWorkloadMapping.upsert({
        where: {
          userId_userGroupId_boardId: {
            userId,
            userGroupId,
            boardId,
          },
        },
        create: {
          userId,
          userGroupId,
          boardId,
          workspaceId,
          activeTasks,
          totalTasks,
          createdBy,
        },
        update: {
          activeTasks,
          totalTasks,
        },
      }),
  );
}
