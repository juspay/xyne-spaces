import { db } from '@/database/client';
import { repositories } from '@/database/repositories';
import { currentWorkspaceScope } from '@/database/tenant/context';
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
