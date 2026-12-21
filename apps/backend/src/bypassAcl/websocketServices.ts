import { inWorkspace } from './base';
import { repositories } from '@/database/repositories';
import { db } from '@/database/client';
import { activityTrackingService, type ActivityEventPayload } from '@/services/activityTrackingService';

/**
 * Socket.io handlers run outside any HTTP request, so there is no ambient tenant context. The socket
 * was authenticated from a verified access token, which carries the user and their workspace: every op
 * here runs inside that workspace, so the per-table ACL still applies.
 */
export type SocketScope = { userId: string; workspaceId: string };

/** On connect: the socket user's own row with its workspace. */
export function loadSocketUserWithWorkspaceData(scope: SocketScope) {
  return inWorkspace(['User', 'Workspace'], 'websocket connect: the token user and their workspace', scope, async () =>
    await repositories.users.findByIdWithWorkspace(scope.userId));
}

/** Subscribe checks: a channel, read in the socket's workspace. */
export function findChannelForSocketData(scope: SocketScope, channelId: string) {
  return inWorkspace(['Channel'], 'websocket subscribe: channel access check in the socket workspace', scope, async () =>
    await repositories.channels.findById(channelId));
}

/** Subscribe checks: a conversation (thread), read in the socket's workspace. */
export function findConversationForSocketData(scope: SocketScope, conversationId: string) {
  return inWorkspace(['Conversation'], 'websocket subscribe: thread access check in the socket workspace', scope, async () =>
    await repositories.conversations.findById(conversationId));
}

/** Subscribe checks: whether the socket user participates in a private channel. */
export function isChannelParticipantForSocketData(scope: SocketScope, channelId: string) {
  return inWorkspace(['ChannelParticipant'], 'websocket subscribe: private-channel membership of the socket user', scope, async () =>
    await repositories.channelParticipants.isParticipant(channelId, scope.userId));
}

/**
 * Ticket-count room checks: whether the socket user can see this project, board or group. Read in the
 * socket's workspace, so the per-table ACL decides: another workspace's entity, or a private one the
 * user is not in, reads as not found.
 */
export function canSeeTicketCountsEntityData(scope: SocketScope, kind: 'project' | 'board' | 'group', id: string): Promise<boolean> {
  return inWorkspace(['Project', 'Board', 'UserGroup'], 'websocket ticket-count room: the entity must be visible to the socket user', scope, async () => {
    const select = { id: true } as const;
    const row =
      kind === 'project'
        ? await db.project.findUnique({ where: { id }, select })
        : kind === 'board'
          ? await db.board.findUnique({ where: { id }, select })
          : await db.userGroup.findUnique({ where: { id }, select });
    return row !== null;
  });
}

/** Analytics events sent over the socket, saved in the socket user's workspace. */
export function saveSocketActivityEventData(scope: SocketScope, event: ActivityEventPayload) {
  return inWorkspace(['UserActivityEvent'], 'websocket activity event: saved for the socket user in their workspace', scope, async () =>
    await activityTrackingService.saveActivityEvent(event));
}
