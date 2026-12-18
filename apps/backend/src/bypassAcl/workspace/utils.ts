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

/** The groups a member belongs to. A guest's ACL hides even their own memberships, yet pausing must reach every group they are assigned from. */
export function findMemberUserGroupIds(userId: string) {
  return inWorkspace(
    ['UserGroupMapping'],
    "reads the member's own group memberships, which a guest's ACL hides",
    currentWorkspaceScope(),
    async () => {
      const mappings = await db.userGroupMapping.findMany({
        where: { userId },
        select: { userGroupId: true },
      });
      return mappings.map((m) => m.userGroupId);
    },
  );
}

/** The assignment settings of a member's groups, read for a pause or resume. */
export function findAssignmentGroupSettings(userGroupIds: string[]) {
  return inWorkspace(
    ['UserGroup'],
    "reads the settings of the member's own groups, which a guest's ACL hides",
    currentWorkspaceScope(),
    async () =>
      db.userGroup.findMany({
        where: { id: { in: userGroupIds } },
        select: { id: true, workspaceId: true, reassignOnUnavailable: true },
      }),
  );
}

/** Subscribers (isNotified) of these groups, told when a member pauses or resumes. */
export function findGroupSubscriberIds(userGroupIds: string[]) {
  return inWorkspace(
    ['UserGroupMapping'],
    "finds every subscriber of the member's groups, not only rows the caller can see",
    currentWorkspaceScope(),
    async () => {
      const mappings = await db.userGroupMapping.findMany({
        where: { userGroupId: { in: userGroupIds }, isNotified: true },
        select: { userId: true },
      });
      return [...new Set(mappings.map((m) => m.userId))];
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
