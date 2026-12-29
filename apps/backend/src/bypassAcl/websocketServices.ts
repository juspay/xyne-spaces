import { inWorkspace } from './base';
import type { TransitCaller } from '@/services/encryption/types';
import { transformPayloadForClient } from '@/services/encryption/transformForRecipient';
import { previewForWorkspaceLogin } from '@/services/encryption/unreadableBuilder';
import { repositories } from '@/database/repositories';
import { activityTrackingService, type ActivityEventPayload } from '@/services/activityTrackingService';
import { runWithScopeParent } from '@/services/scopeContext';
import type { Parent } from '@/services/scopeParent';
import { presenceCleanupQueue } from '@/queues/presenceCleanupQueue';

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

/** Analytics events sent over the socket, saved in the socket user's workspace, for that user (no request token). */
export function saveSocketActivityEventData(scope: SocketScope, event: ActivityEventPayload) {
  return runWithScopeParent({ kind: 'user', id: scope.userId }, () =>
    inWorkspace(['UserActivityEvent'], 'websocket activity event: saved for the socket user in their workspace', scope, async () =>
      await activityTrackingService.saveActivityEvent(event)));
}

/**
 * Redis-driven pushes run outside any context: a push's encryption calls are made in the workspace
 * of the socket it goes to, for the record pushed (`parent`: the scope token signed for the call names it).
 * A payload's storage ciphertext, re-encrypted for one recipient socket.
 */
export function transformPushForSocket<T>(scope: SocketScope, parent: Parent, data: T, caller: TransitCaller) {
  return runWithScopeParent(parent, () =>
    inWorkspace([], 'websocket push: per-recipient transform in the socket workspace', scope, async () =>
      await transformPayloadForClient(data, caller, scope.workspaceId)));
}

/** A notification's preview for one socket's workspace login, in that workspace, for that notification. */
export function notificationPreviewForSocket(scope: SocketScope, parent: Parent, ...args: Parameters<typeof previewForWorkspaceLogin>) {
  return runWithScopeParent(parent, () =>
    inWorkspace([], 'websocket push: notification preview in the socket workspace', scope, async () =>
      await previewForWorkspaceLogin(...args)));
}

/**
 * On the last disconnect: queues the grace-period job that marks the socket user offline, from the socket's
 * workspace (the job is for the user, and is queued only for a user of the workspace it is queued from).
 */
export function scheduleOfflineJobForSocketUser(scope: SocketScope) {
  return inWorkspace([], 'websocket disconnect: queue the socket user\'s offline job from their workspace', scope, async () =>
    await presenceCleanupQueue.scheduleOfflineJob(scope.userId));
}
