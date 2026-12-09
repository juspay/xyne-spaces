import { OrgRole } from '@xyne/shared';
import { db } from '@/database/client';
import { repositories } from '@/database/repositories';
import { currentWorkspaceScope } from '@/database/tenant/context';
import { canvasAuthService } from '@/services/canvasAuthService';
import { inWorkspace } from '../base';

/** POST /app-management/org-names: names of the requested orgs, which may include the app's origin org. */
export function findOrgNamesByIds(ids: string[]) {
  return inWorkspace(
    ['Organization'],
    "resolves names for the requested orgs, which may include the app's origin org",
    currentWorkspaceScope(),
    async () => db.organization.findMany({ where: { orgId: { in: ids } }, select: { orgId: true, name: true } }),
  );
}

/**
 * Another user's calendar calls. The per-user Call ACL would keep only the calls the requester is
 * also on, which is not the set the endpoint exists to show; the caller checks workspace
 * membership and its projection governs disclosure.
 */
export function getOtherUserCalendarCalls(userId: string, fromDate: Date, toDate: Date) {
  return inWorkspace(
    ['Call', 'CallParticipant'],
    "another user's calendar: the per-user Call ACL would keep only calls the requester is also on",
    currentWorkspaceScope(),
    async () => repositories.calls.getCalendarCallsForUser(userId, fromDate, toDate),
  );
}

/** Who is on a call of another user's calendar; the query itself only matches a call on that calendar. */
export function getOtherUserCalendarCallParticipantIds(callId: string, userId: string) {
  return inWorkspace(
    ['Call', 'CallParticipant'],
    "participants of a call on another user's calendar: the per-user Call ACL would hide it",
    currentWorkspaceScope(),
    async () => repositories.calls.getCalendarCallParticipantIds(callId, userId),
  );
}

/** A mentioned user's canvas access: direct comment mentions use the same rules as opening the canvas. */
export function checkMentionedUserCanvasAccess(canvasId: string, mentionId: string) {
  return inWorkspace(
    ['Canvas', 'CanvasParticipant'],
    "checks the mentioned user's canvas access, not the mentioner's",
    currentWorkspaceScope(),
    async () => canvasAuthService.checkCanvasAccess(canvasId, mentionId),
  );
}

/** Existing team drafts (userId: null) of these conversations. */
export function listTeamDraftConversations(conversationIds: string[]) {
  return inWorkspace(
    ['EmailDraft'],
    'team drafts (userId null) belong to no single user, so the per-user ACL would hide them',
    currentWorkspaceScope(),
    async () =>
      db.emailDraft.findMany({
        where: { conversationId: { in: conversationIds }, userId: null },
        select: { conversationId: true },
      }),
  );
}

/** The ids of `userIds` in `workspaceId`, for a caller checking they all belong to its workspace. */
export function listWorkspaceUserIds(userIds: string[], workspaceId: string) {
  return inWorkspace(
    ['User'],
    "checks the target users are in the caller's workspace, whether or not the caller can see them",
    currentWorkspaceScope(),
    async () => db.user.findMany({ where: { id: { in: userIds }, workspaceId }, select: { id: true } }),
  );
}

/** An active org ADMIN/OWNER of the org. */
export function isOrgAdmin(callerEmail: string, orgId: string): Promise<boolean> {
  return inWorkspace(
    ['OrgMember'],
    "reads the caller's org membership to authorize an invitation review",
    currentWorkspaceScope(),
    async () => {
      const orgMember = await db.orgMember.findFirst({
        where: { email: callerEmail.toLowerCase(), orgId, leftAt: null, role: { in: [OrgRole.ADMIN, OrgRole.OWNER] } },
        select: { memberId: true },
      });
      return !!orgMember;
    },
  );
}

/** Every scheduled message in the channels the caller administers. */
export function listScheduledMessagesInChannels(channelIds: string[]) {
  return inWorkspace(
    ['ScheduledMessage'],
    'a channel admin sees every scheduled message in the channels they administer',
    currentWorkspaceScope(),
    async () =>
      db.scheduledMessage.findMany({
        where: { channelId: { in: channelIds } },
        orderBy: { createdAt: 'desc' },
      }),
  );
}

/** A scheduled message by id; the caller's checkMutatePermission decides who may change it. */
export function findScheduledMessageById(id: string) {
  return inWorkspace(
    ['ScheduledMessage'],
    'looks up a scheduled message any channel admin may change; checkMutatePermission decides',
    currentWorkspaceScope(),
    async () => db.scheduledMessage.findUnique({ where: { id } }),
  );
}

/** Update a scheduled message; checkMutatePermission authorised a channel admin to edit another user's. */
export function updateScheduledMessageById(id: string, data: Record<string, unknown>) {
  return inWorkspace(
    ['ScheduledMessage'],
    "checkMutatePermission authorised a channel admin to edit another user's message",
    currentWorkspaceScope(),
    async () =>
      db.scheduledMessage.update({
        where: { id },
        data,
      }),
  );
}

/** Delete a scheduled message; checkMutatePermission authorised a channel admin to delete another user's. */
export function deleteScheduledMessageById(id: string) {
  return inWorkspace(
    ['ScheduledMessage'],
    "checkMutatePermission authorised a channel admin to delete another user's message",
    currentWorkspaceScope(),
    async () => db.scheduledMessage.delete({ where: { id } }),
  );
}
