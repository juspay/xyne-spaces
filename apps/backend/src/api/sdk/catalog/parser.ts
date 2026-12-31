/**
 * Argument parsers: SDK operation id -> arguments its target expects.
 *
 * Only operations that need reshaping appear here; anything absent passes its
 * arguments through untouched. Three jobs, all of which exist so the client does
 * not have to know how Zero works:
 *
 *   1. Mint primary keys. Zero's optimistic-write model expects the writer to
 *      supply the id of a row it creates. The SDK API mints it and returns it, so the
 *      caller gets the id without inventing it.
 *   2. Stamp timestamps. These are *server* time. Taking them from the client's
 *      clock — as the old client-side registry did — meant a skewed laptop wrote
 *      skewed rows.
 *   3. Fill arguments that are required by a schema but meaningless to a caller:
 *      ACL hints like `isMember`, page defaults, `null` placeholders for optional
 *      filters that are nullable rather than omissible.
 *
 * Message bodies also get their mention shorthand (`@Name[userId]`) expanded to
 * the markup that makes a mention notify, before their parser runs — see
 * `MENTION_FIELDS` and `mentions.ts`.
 */

import { randomUUID } from 'crypto';
import { SdkApiError } from '../errors';
import { expandMentions } from './mentions';
import type { ParsedArgs, ArgsParser } from './types';

/** Server-side row id, in the same format Zero's own clients generate. */
function newId(): string {
  return randomUUID();
}

/** Epoch milliseconds, from the server clock. */
function now(): number {
  return Date.now();
}

/** Most rows one ticket-table page may ask for; deeper reads follow the `start` cursor. */
const TICKET_PAGE_MAX = 500;

/**
 * One fresh id per key, for mutators that create a row per element of a list —
 * inviting five people to a call needs five participant ids.
 */
function newIdMap(keys: readonly string[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const key of keys) map[key] = newId();
  return map;
}

export const ARG_PARSERS: Readonly<Record<string, ArgsParser>> = {
  // ----- activities -----
  'activities.listPaginated': (args): ParsedArgs => ({
    args: {
      limit: args.limit ?? 50,
      start: args.start ?? null,
      types: args.types ?? [],
    },
  }),
  'activities.markAsUnread': (args): ParsedArgs => ({
    args: { activityId: args.activityId, timestamp: now() },
  }),
  'activities.markThreadAsRead': (args): ParsedArgs => ({
    args: {
        conversationId: args.conversationId,
        draftMessage: args.draftMessage ?? '',
        draftMessageId: newId(),
        timestamp: now(),
        participantId: newId(),
      },
  }),
  'activities.markMissedCallsAsRead': (_args): ParsedArgs => ({
    args: {},
  }),
  'activities.dismissNudge': (args): ParsedArgs => ({
    args: { nudgeId: args.nudgeId, timestamp: now() },
  }),
  'activities.actOnNudge': (args): ParsedArgs => ({
    args: {
      nudgeId: args.nudgeId,
      ...(args.actionResult !== undefined ? { actionResult: args.actionResult } : {}),
      timestamp: now(),
    },
  }),
  'activities.markAsReadByFilter': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),

  // ----- admin -----
  'admin.listAvailableOrgs': (_args): ParsedArgs => ({
    args: {},
  }),
  'admin.updateWorkspace': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  // 'admin.createOrg': (args): ParsedArgs => ({
    // args: { ...args, timestamp: now() },
  // }),
  'admin.addOrgToWorkspace': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'admin.removeOrgFromWorkspace': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'admin.addOrgMember': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'admin.updateOrgMemberRole': (args): ParsedArgs => ({
    args: { memberId: args.memberId, updates: { role: args.role } },
  }),
  'admin.removeOrgMember': (args): ParsedArgs => ({
    args: { memberId: args.memberId, timestamp: now() },
  }),
  'admin.updateUserRole': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'admin.removeUser': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'admin.revokeInvitation': (args): ParsedArgs => ({
    args: { invitationId: args.invitationId, timestamp: now() },
  }),
  'admin.listRoles': (args): ParsedArgs => ({
    args: {
      ...(args?.limit !== undefined ? { limit: args.limit } : {}),
      start: args?.start ?? null,
    },
  }),
  'admin.createRole': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'admin.updateRole': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'admin.addRoleMembers': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'admin.grantAccess': (args): ParsedArgs => ({
    args: { grants: args.grants, timestamp: now() },
  }),
  'admin.updateAccess': (args): ParsedArgs => ({
    args: { updates: args.updates, timestamp: now() },
  }),
  'admin.listInstalledApps': (args): ParsedArgs => ({
    args: { limit: args?.limit ?? 50, start: args?.start ?? null },
  }),
  'admin.listOrgApps': (args): ParsedArgs => ({
    args: {
        orgId: args.orgId,
        limit: args?.limit ?? 50,
        start: args?.start ?? null,
      },
  }),
  'admin.listMarketplaceApps': (args): ParsedArgs => ({
    args: { limit: args?.limit ?? 50, start: args?.start ?? null },
  }),
  'admin.updateApp': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),

  // ----- automations -----
  'automations.listWorkflows': (args): ParsedArgs => ({
    args: { limit: args?.limit ?? 50, start: args?.start ?? null },
  }),
  'automations.createProposal': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'automations.update': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'automations.submitForApproval': (args): ParsedArgs => ({
    args: { id: args.id, timestamp: now() },
  }),
  'automations.revoke': (args): ParsedArgs => ({
    args: { id: args.id, timestamp: now() },
  }),
  'automations.approve': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'automations.reject': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'automations.activate': (args): ParsedArgs => ({
    args: { id: args.id, timestamp: now() },
  }),
  'automations.disable': (args): ParsedArgs => ({
    args: {
      id: args.id,
      timestamp: now(),
      ...(args.cancelQueued !== undefined ? { cancelQueued: args.cancelQueued } : {}),
    },
  }),
  'automations.archive': (args): ParsedArgs => ({
    args: { id: args.id, timestamp: now() },
  }),

  // ----- boards -----
  'boards.update': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'boards.syncTransitions': (args): ParsedArgs => ({
    args: {
      boardId: args.boardId,
      transitions: args.transitions,
      now: now(),
    },
  }),
  'boards.updateFlowPlan': (args): ParsedArgs => ({
    args: {
        boardId: args.boardId,
        plan: args.plan,
        timestamp: now(),
      },
  }),

  // ----- calls -----
  'calls.listHistory': (args): ParsedArgs => ({
    args: { limit: args.limit ?? 50, start: args.start ?? null },
  }),
  'calls.listSummaryTemplates': (_args): ParsedArgs => ({
    args: {},
  }),
  'calls.listRecordings': (args): ParsedArgs => ({
    args: { limit: args.limit ?? 50, start: args.start ?? null },
  }),
  'calls.listCreatedRecordings': (args): ParsedArgs => ({
    args: {
      limit: args.limit ?? 50,
      start: args.start ?? null,
      // Required key, nullable value: the schema says `.nullable()`, not
      // `.optional()`, so it must be sent even when filtering by nobody.
      participantId: args.participantId ?? null,
    },
  }),
  'calls.listSharedRecordings': (args): ParsedArgs => ({
    args: {
      limit: args.limit ?? 50,
      start: args.start ?? null,
      // Required key, nullable value: the schema says `.nullable()`, not
      // `.optional()`, so it must be sent even when filtering by nobody.
      participantId: args.participantId ?? null,
    },
  }),
  'calls.listParticipatedHistory': (args): ParsedArgs => ({
    args: { limit: args.limit ?? 50, start: args.start ?? null },
  }),
  'calls.getByExternalId': (args): ParsedArgs => ({
    // The catalog names the external id `callId`; the SDK names it for what it is.
    args: { callId: args.externalId ?? args.callId },
  }),
  // initiate / join / leave are direct routes onto the calls controller, which
  // provisions the room and mints its own ids. A caller-supplied callId,
  // externalId or roomLink from the old mutator has nothing left to bind to and
  // is dropped; the response carries the ids the server chose.
  'calls.initiate': (args): ParsedArgs => ({
    args: {
      channelId: args.channelId,
      callType: args.callType,
      ...(args.targetUserIds ? { invitedUserIds: args.targetUserIds } : {}),
      ...(args.conversationId ? { conversationId: args.conversationId } : {}),
    },
  }),
  'calls.join': (args): ParsedArgs => ({
    // The controller resolves this as the call's external id.
    args: { callId: args.callId },
  }),
  'calls.leave': (args): ParsedArgs => ({
    args: { callId: args.callId },
  }),
  'calls.reject': (args): ParsedArgs => ({
    args: { callId: args.callId, timestamp: now() },
  }),
  'calls.cancel': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'calls.invite': (args): ParsedArgs => ({
    args: {
      callId: args.callId,
      userIds: args.userIds,
      timestamp: now(),
      participantIds: newIdMap(args.userIds),
    },
  }),
  'calls.requestToJoin': (args): ParsedArgs => ({
    args: {
      callId: args.callId,
      participantId: newId(),
      timestamp: now(),
    },
  }),
  'calls.cancelJoinRequest': (args): ParsedArgs => ({
    args: { callId: args.callId, timestamp: now() },
  }),

  // ----- canvases -----
  'canvases.list': (args): ParsedArgs => ({
    args: {
      limit: args.limit ?? 50,
      start: args.start ?? null,
      ...(args.includeQuartoDocs !== undefined
        ? { includeQuartoDocs: args.includeQuartoDocs }
        : {}),
      ...(args.direction ? { direction: args.direction } : {}),
    },
  }),
  'canvases.listQuartoDocs': (args): ParsedArgs => ({
    args: {
      limit: args.limit ?? 50,
      start: args.start ?? null,
      ...(args.direction ? { direction: args.direction } : {}),
    },
  }),
  'canvases.listByChannel': (args): ParsedArgs => ({
    args: {
      channelId: args.channelId,
      limit: args.limit ?? 50,
      start: args.start ?? null,
      ...(args.includeQuartoDocs !== undefined
        ? { includeQuartoDocs: args.includeQuartoDocs }
        : {}),
    },
  }),
  'canvases.listQuartoDocsByChannel': (args): ParsedArgs => ({
    args: {
      channelId: args.channelId,
      limit: args.limit ?? 50,
      start: args.start ?? null,
    },
  }),
  'canvases.createFolder': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'canvases.updateFolder': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'canvases.create': (args): ParsedArgs => ({
    args: {
      ...args,
      timestamp: now(),
      participantId: newId(),
      // Share-link tokens, minted up front so the canvas is shareable at once.
      viewAccessId: newId(),
      editAccessId: newId(),
    },
  }),
  'canvases.update': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'canvases.toggleStarred': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'canvases.addParticipants': (args): ParsedArgs => ({
    args: {
      canvasId: args.canvasId,
      userIds: args.userIds,
      role: args.role,
      timestamp: now(),
      participantIds: newIdMap(Array.isArray(args.userIds) ? args.userIds : []),
    },
  }),
  'canvases.addGroupParticipant': (args): ParsedArgs => ({
    args: { ...args, participantId: newId(), timestamp: now() },
  }),
  'canvases.addChannelParticipant': (args): ParsedArgs => ({
    args: { ...args, participantId: newId(), timestamp: now() },
  }),
  'canvases.updateParticipantRole': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'canvases.updateGroupParticipantRole': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'canvases.updateChannelParticipantRole': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'canvases.createCommentThread': (args): ParsedArgs => ({
    args: {
      threadId: args.threadId,
      commentId: args.commentId,
      canvasId: args.canvasId,
      blockId: args.blockId,
      body: args.body,
      ...(args.anchorText ? { anchorText: args.anchorText } : {}),
      mentionedUserIds: args.mentionedUserIds ?? [],
      timestamp: now(),
    },
  }),
  'canvases.replyToThread': (args): ParsedArgs => ({
    args: {
      commentId: args.commentId,
      threadId: args.threadId,
      canvasId: args.canvasId,
      body: args.body,
      mentionedUserIds: args.mentionedUserIds ?? [],
      timestamp: now(),
    },
  }),
  'canvases.updateComment': (args): ParsedArgs => ({
    args: {
      commentId: args.commentId,
      body: args.body,
      mentionedUserIds: args.mentionedUserIds ?? [],
      timestamp: now(),
    },
  }),
  'canvases.deleteComment': (args): ParsedArgs => ({
    args: { commentId: args.commentId, timestamp: now() },
  }),
  'canvases.setThreadStatus': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'canvases.saveVersion': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'canvases.restoreVersion': (args): ParsedArgs => ({
    args: { id: args.id, timestamp: now() },
  }),

  // ----- channels -----
  'channels.listAll': (args): ParsedArgs => ({
    args: { updatedAt: args?.updatedAt },
  }),
  'channels.join': (args): ParsedArgs => ({
    args: {
      channelId: args.channelId,
      channelParticipantId: newId(),
      channelUserStatusId: newId(),
      timestamp: now(),
    },
  }),
  'channels.leave': (args): ParsedArgs => ({
    args: { channelId: args.channelId, updatedAt: now() },
  }),
  'channels.addParticipants': (args): ParsedArgs => ({
    args: {
        channelId: args.channelId,
        userIds: args.userIds,
        timestamp: now(),
        participantIds: newIdMap(args.userIds),
        userStatusIds: newIdMap(args.userIds),
      },
  }),
  'channels.removeParticipant': (args): ParsedArgs => ({
    args: {
        channelId: args.channelId,
        targetUserId: args.userId,
        updatedAt: now(),
      },
  }),
  'channels.updateParticipantRole': (args): ParsedArgs => ({
    args: {
      channelId: args.channelId,
      targetUserId: args.userId,
      newRole: args.role,
      timestamp: now(),
      conversationId: newId(),
      messageId: newId(),
      conversationParticipantId: newId(),
    },
  }),
  'channels.rename': (args): ParsedArgs => ({
    args: {
      channelId: args.channelId,
      name: args.name,
      timestamp: now(),
    },
  }),
  'channels.updateDescription': (args): ParsedArgs => ({
    args: {
        channelId: args.channelId,
        description: args.description,
        timestamp: now(),
        conversationId: newId(),
        messageId: newId(),
        conversationParticipantId: newId(),
      },
  }),
  'channels.toggleStarred': (args): ParsedArgs => ({
    args: { channelId: args.channelId, updatedAt: now() },
  }),
  'channels.markAsViewed': (args): ParsedArgs => ({
    args: {
      channelId: args.channelId,
      ...(args.conversationId ? { conversationId: args.conversationId } : {}),
      timestamp: now(),
      draftMessage: args.draftMessage ?? '',
      draftMessageId: newId(),
    },
  }),
  'channels.moveToSection': (args): ParsedArgs => ({
    args: {
      channelId: args.channelId,
      sectionId: args.sectionId,
      position: args.position,
      timestamp: now(),
    },
  }),
  'channels.createSection': (args): ParsedArgs => ({
    args: {
      id: args.id,
      name: args.name,
      position: args.position,
      emoji: args.emoji ?? null,
      timestamp: now(),
    },
  }),
  'channels.updateSection': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'channels.removeSection': (args): ParsedArgs => ({
    args: { id: args.id, timestamp: now() },
  }),
  'channels.closeDm': (args): ParsedArgs => ({
    args: { channelId: args.channelId, updatedAt: now() },
  }),
  'channels.reopenDm': (args): ParsedArgs => ({
    args: { channelId: args.channelId, updatedAt: now() },
  }),
  'channels.promoteToChannel': (args): ParsedArgs => ({
    args: {
      ...args,
      conversationId: newId(),
      messageId: newId(),
      timestamp: now(),
    },
  }),
  'channels.markUnreadFrom': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'channels.setSelectedBoard': (args): ParsedArgs => ({
    args: { ...args, updatedAt: now() },
  }),
  'channels.listParticipantsPaginated': (args): ParsedArgs => ({
    args: {
      channelId: args.channelId,
      limit: args.limit ?? 50,
      start: args.start ?? null,
    },
  }),
  'channels.listHumanParticipants': (args): ParsedArgs => ({
    args: {
      channelId: args.channelId,
      limit: args.limit ?? 50,
      start: args.start ?? null,
    },
  }),
  'channels.listUserStatuses': (args): ParsedArgs => ({
    args: {},
    mapResult: (data) =>
      (data as Array<{ channelId: string }>).filter((row) => row.channelId === args.channelId),
  }),
  'channels.hasBoards': (args): ParsedArgs => ({
    args: { channelId: args.channelId },
    // The query is a one-row probe; the caller asked a yes-or-no question.
    mapResult: (data) => Array.isArray(data) ? data.length > 0 : Boolean(data),
  }),
  'channels.listDmsWithLatestMessage': (args): ParsedArgs => ({
    args: {
      limit: args.limit ?? 50,
      start: args.start ?? null,
      ...(args.direction ? { direction: args.direction } : {}),
    },
  }),
  'channels.linkBoards': (args): ParsedArgs => {
    // Keyed by board id, so the caller can tell which mapping is which board's.
    const mappingIds = newIdMap(Array.isArray(args.boardIds) ? args.boardIds : []);
    return {
      args: {
        channelId: args.channelId,
        boards: Object.entries(mappingIds).map(([boardId, mappingId]) => ({ mappingId, boardId })),
        timestamp: now(),
      },
      generated: mappingIds,
    };
  },

  // ----- collections -----
  'collections.list': (args): ParsedArgs => ({
    args: { ...(args ?? {}) },
  }),
  'collections.listWithItems': (args): ParsedArgs => ({
    args: { ...(args ?? {}) },
  }),
  'collections.create': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'collections.update': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'collections.delete': (args): ParsedArgs => ({
    args: { id: args.id, timestamp: now() },
  }),
  'collections.createFolder': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'collections.renameItem': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'collections.deleteItem': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'collections.grantPermission': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),

  // ----- conversations -----
  'conversations.listByChannel': (args): ParsedArgs => ({
    args: {
      channelId: args.channelId,
      isMember: args.isMember ?? true,
      limit: args.limit ?? 50,
      start: args.start ?? null,
      direction: args.direction ?? 'forward',
    },
  }),
  'conversations.listLatestByChannel': (args): ParsedArgs => ({
    args: {
      channelId: args.channelId,
      isMember: args.isMember ?? true,
      limit: args.limit ?? 20,
    },
  }),
  'conversations.getWithChannel': (args): ParsedArgs => ({
    args: {
      conversationId: args.conversationId,
      channelId: args.channelId,
      isMember: args.isMember ?? true,
    },
  }),
  'conversations.getThread': (args): ParsedArgs => ({
    args: {
      conversationId: args.conversationId,
      ...(args.channelId ? { channelId: args.channelId } : {}),
      isMember: args.isMember ?? true,
    },
  }),
  'conversations.listPinned': (args): ParsedArgs => ({
    args: {
        channelId: args.channelId,
        isMember: args.isMember ?? true,
      },
  }),
  'conversations.getLatest': (args): ParsedArgs => ({
    args: {
        channelId: args.channelId,
        isMember: args.isMember ?? true,
      },
  }),
  'conversations.listLabels': (args): ParsedArgs => ({
    args: { isMember: true, ...args },
  }),
  'conversations.listAppliedLabels': (args): ParsedArgs => ({
    args: { isMember: true, ...args },
  }),
  'conversations.create': (args): ParsedArgs => ({
    args: {
      channelId: args.channelId,
      content: args.content,
      type: args.type ?? 'USER',
      conversationId: args.conversationId,
      messageId: args.messageId,
      timestamp: now(),
      ...(args.attachmentIds ? { attachmentIds: args.attachmentIds } : {}),
    },
  }),
  'conversations.forwardMessage': (args): ParsedArgs => ({
    args: {
      targetChannelId: args.targetChannelId,
      originalMessageId: args.originalMessageId,
      ...(args.optionalMessage ? { optionalMessage: args.optionalMessage } : {}),
      conversationId: args.conversationId,
      messageId: args.messageId,
      timestamp: now(),
      conversationParticipantId: newId(),
    },
  }),
  'conversations.subscribe': (args): ParsedArgs => ({
    args: {
        conversationId: args.conversationId,
        timestamp: now(),
        participantId: newId(),
      },
  }),
  'conversations.markUnreadFrom': (args): ParsedArgs => ({
    args: {
        conversationId: args.conversationId,
        messageId: args.messageId,
        participantId: newId(),
        timestamp: now(),
      },
  }),
  'conversations.getByTimestamp': (args): ParsedArgs => ({
    args: {
      channelId: args.channelId,
      timestamp: args.timestamp,
      isMember: args.isMember ?? true,
    },
  }),
  'conversations.listForUser': (args): ParsedArgs => ({
    args: {
      userId: args.userId ?? '',
      limit: args.limit ?? 50,
      start: args.start ?? null,
    },
  }),
  'conversations.setTagTypes': (args): ParsedArgs => ({
    args: {
      conversationId: args.conversationId,
      types: args.types,
      ...(args.note !== undefined ? { note: args.note } : {}),
      timestamp: now(),
    },
  }),

  // ----- dashboards -----
  'dashboards.upsert': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'dashboards.updateLayout': (args): ParsedArgs => ({
    args: {
      // A tile's position is stored as its serialized grid cell, keyed by query id.
      updates: (Array.isArray(args.updates) ? args.updates : []).map(
        (update: { id: string; position: unknown }) => ({
          id: update.id,
          position:
            update.position && typeof update.position === 'object'
              ? JSON.stringify(update.position)
              : update.position,
        }),
      ),
      timestamp: now(),
    },
  }),
  'dashboards.upsertQuery': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'dashboards.reorderQueries': (args): ParsedArgs => ({
    args: { orderedMappingIds: args.orderedMappingIds, timestamp: now() },
  }),

  // ----- email -----
  'email.setChannelPreference': (args): ParsedArgs => ({
    args: {
      ...args,
      // Stored as one comma-separated string.
      ...(Array.isArray(args.defaultCc) ? { defaultCc: args.defaultCc.join(',') } : {}),
    },
  }),
  'email.listForConversations': (args): ParsedArgs => ({
    args: {
      conversationIds: args.conversationIds,
      channelId: args.channelId,
      isMember: args.isMember ?? true,
    },
  }),
  'email.listSent': (args): ParsedArgs => ({
    args: {
      channelId: args.channelId,
      limit: args.limit ?? 50,
      start: args.start ?? null,
      ...(args.scope ? { scope: args.scope } : {}),
    },
  }),
  'email.listDrafts': (args): ParsedArgs => ({
    args: {
      channelId: args.channelId,
      limit: args.limit ?? 50,
      start: args.start ?? null,
    },
  }),
  'email.getDraftForConversation': (args): ParsedArgs => ({
    args: {
      conversationId: args.conversationId,
      channelId: args.channelId,
      isMember: args.isMember ?? true,
    },
  }),
  'email.listLabels': (args): ParsedArgs => ({
    args: { isMember: true, ...args },
  }),
  'email.saveDraft': (args): ParsedArgs => ({
    args: { ...args, updatedAt: now() },
  }),
  'email.saveComposeDraft': (args): ParsedArgs => ({
    args: { ...args, updatedAt: now() },
  }),
  'email.markAsRead': (args): ParsedArgs => ({
    args: { ...args, updatedAt: now() },
  }),
  'email.bulkMarkAsRead': (args): ParsedArgs => ({
    args: { items: args.items, timestamp: now() },
  }),
  'email.createSignature': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'email.updateSignature': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'email.setDefaultSignature': (args): ParsedArgs => ({
    args: { id: args.id, timestamp: now() },
  }),
  'email.createLabel': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'email.applyLabel': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),

  // ----- forms -----
  'forms.update': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'forms.createValue': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'forms.updateValue': (args): ParsedArgs => ({
    args: { ...args, updatedAt: now() },
  }),

  // ----- incidents -----
  'incidents.listRcas': (args): ParsedArgs => ({
    args: { limit: args?.limit ?? 50, start: args?.start ?? null },
  }),
  'incidents.listApplicationReleaseTickets': (args): ParsedArgs => ({
    args: {
      releaseId: args.releaseId,
      ...(args.limit !== undefined ? { limit: args.limit } : {}),
    },
  }),
  'incidents.createRca': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'incidents.updateRca': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'incidents.createImpact': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'incidents.createAction': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'incidents.createAttribution': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'incidents.updateReleaseTicketStatus': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'incidents.setReleaseTicketTestedBy': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'incidents.listReleaseEvents': (args): ParsedArgs => ({
    args: {
        releaseId: args.releaseId,
        limit: Math.min(args.limit ?? 50, 100),
      },
  }),
  'incidents.listReleaseTicketsForBoards': (args): ParsedArgs => ({
    args: {
      boardIds: args.boardIds,
      limit: Math.min(args.limit ?? 100, 1000),
    },
  }),

  // ----- messages -----
  'messages.getLatestInChannel': (args): ParsedArgs => ({
    args: { channelId: args.channelId, isMember: args.isMember ?? true },
    // The successor returns the latest conversation with its opening message
    // attached; the operation has always answered with the message itself.
    mapResult: (data) => (data as { initialMessage?: unknown } | null | undefined)?.initialMessage ?? null,
  }),
  'messages.listMine': (args): ParsedArgs => ({
    args: {
        limit: args.limit ?? 50,
        start: args.start ?? null,
      },
  }),
  'messages.send': (args): ParsedArgs => ({
    args: {
      conversationId: args.conversationId,
      content: args.content,
      type: args.type ?? 'USER',
      messageId: args.messageId,
      timestamp: now(),
      ...(args.showInChannel !== undefined
        ? { showInChannel: args.showInChannel, childConversationId: newId() }
        : {}),
      ...(args.attachmentIds ? { attachmentIds: args.attachmentIds } : {}),
    },
  }),
  'messages.update': (args): ParsedArgs => ({
    args: { ...args },
  }),
  'messages.react': (args): ParsedArgs => ({
    args: {
      messageId: args.messageId,
      emojiName: args.emojiName,
      action: args.action,
      timestamp: now(),
      // Only meaningful when adding; harmless on remove, where the server
      // resolves the existing rows by (message, user, emoji).
      reactionId: newId(),
      countId: newId(),
    },
  }),
  'messages.setShowInChannel': (args): ParsedArgs => ({
    args: {
        messageId: args.messageId,
        showInChannel: args.showInChannel,
        childConversationId: newId(),
        timestamp: now(),
      },
  }),
  'messages.closeSlashCommandArtifact': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'messages.editDraft': (args): ParsedArgs => ({
    args: { id: args.id, content: args.content, timestamp: now() },
  }),
  'messages.sendDraft': (args): ParsedArgs => ({
    args: { id: args.id, timestamp: now() },
  }),
  'messages.schedule': (args): ParsedArgs => ({
    args: {
      id: args.id,
      channelId: args.channelId,
      content: args.content,
      scheduledFor: args.scheduledFor,
      ...(args.conversationId ? { conversationId: args.conversationId } : {}),
      timestamp: now(),
    },
  }),
  'messages.cancelScheduled': (args): ParsedArgs => ({
    args: { id: args.id, timestamp: now() },
  }),
  'messages.reschedule': (args): ParsedArgs => ({
    args: {
        id: args.id,
        scheduledFor: args.scheduledFor,
        timestamp: now(),
      },
  }),
  'messages.editScheduled': (args): ParsedArgs => ({
    args: { id: args.id, content: args.content, updatedAt: now() },
  }),
  'messages.sendScheduledNow': (args): ParsedArgs => ({
    args: { id: args.id, timestamp: now() },
  }),
  'messages.scheduledToDraft': (args): ParsedArgs => ({
    args: { id: args.id, timestamp: now() },
  }),
  'messages.listChannelAttachments': (args): ParsedArgs => ({
    args: {
      channelId: args.channelId,
      limit: args.limit ?? 50,
      start: args.start ?? null,
      direction: args.direction ?? 'forward',
    },
  }),
  'messages.listScheduledPaginated': (args): ParsedArgs => ({
    args: {
      limit: args.limit ?? 50,
      ...(args.statuses ? { statuses: args.statuses } : {}),
      start: args.start ?? null,
    },
  }),
  'messages.addDraftAttachments': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'messages.clearDraft': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),

  // ----- preferences -----
  'preferences.get': (_args): ParsedArgs => ({
    args: {},
  }),
  'preferences.setNotificationSettings': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'preferences.setNotificationKeywords': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'preferences.setChannelNotifications': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'preferences.setChannelSortOrder': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'preferences.setSidebarGroup': (args): ParsedArgs => ({
    args: {
      id: args.id,
      group: args.group,
      ...(args.filterMode ? { filterMode: args.filterMode } : {}),
      ...(args.sortOrder ? { sortOrder: args.sortOrder } : {}),
      timestamp: now(),
    },
  }),
  'preferences.setEnterSendsMessage': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'preferences.setShowThreadTags': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'preferences.setAllowThreadBroadcastMentions': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'preferences.updateProfile': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'preferences.updatePresence': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'preferences.addBookmark': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'preferences.removeBookmark': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'preferences.createSavedView': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'preferences.updateSavedView': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'preferences.shareSavedView': (args): ParsedArgs => {
    const accessId = newId();
    return {
      args: {
        id: accessId,
        viewId: args.viewId,
        entityType: args.entityType,
        entityId: args.entityId,
        timestamp: now(),
      },
      generated: { accessId },
    };
  },
  'preferences.unshareSavedView': (args): ParsedArgs => ({
    args: { id: args.accessId },
  }),

  // ----- projects -----
  'projects.update': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),

  // ----- recaps -----
  'recaps.saveSubscriptions': (args): ParsedArgs => ({
    args: { channelIds: args.channelIds, timestamp: now() },
  }),
  'recaps.setCustomPrompt': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'recaps.markSeen': (args): ParsedArgs => ({
    args: { recapDate: args.recapDate, timestamp: now() },
  }),
  'recaps.markChannelRead': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'recaps.markChannelUnread': (args): ParsedArgs => ({
    args: { channelId: args.channelId, timestamp: now() },
  }),

  // ----- supportTickets -----
  'supportTickets.list': (args): ParsedArgs => ({
    args: {
      channelId: args.channelId,
      isMember: args.isMember ?? true,
      limit: args.limit ?? 50,
      start: args.start ?? null,
      dir: args.dir ?? 'forward',
      ...(args.assignedTo ? { assignedTo: args.assignedTo } : {}),
      ...(args.priority ? { priority: args.priority } : {}),
      ...(args.stageName ? { stageName: args.stageName } : {}),
    },
  }),
  'supportTickets.listFiltered': (args): ParsedArgs => ({
    args: {
      ...args,
      isMember: args.isMember ?? true,
      // Required by the query even when empty.
      dynamicFieldFilters: args.dynamicFieldFilters ?? [],
    },
  }),
  'supportTickets.get': (args): ParsedArgs => ({
    args: {
        id: args.id,
        channelId: args.channelId,
        isMember: args.isMember ?? true,
      },
  }),
  'supportTickets.getByKey': (args): ParsedArgs => ({
    args: {
      xyneId: args.xyneId,
      workspaceId: args.workspaceId,
      channelId: args.channelId,
      isMember: args.isMember ?? true,
    },
  }),
  'supportTickets.getDetail': (args): ParsedArgs => ({
    args: {
      workspaceId: args.workspaceId,
      channelId: args.channelId,
      ...(args.id ? { id: args.id } : {}),
      ...(args.xyneId ? { xyneId: args.xyneId } : {}),
      isMember: args.isMember ?? true,
    },
  }),
  'supportTickets.listForEmailChannels': (args): ParsedArgs => ({
    args: {
      ...(args.channelId ? { channelId: args.channelId } : {}),
      ...(args.merchantMid ? { merchantMid: args.merchantMid } : {}),
    },
  }),
  'supportTickets.listKanban': (args): ParsedArgs => ({
    args: {
      ...args,
      isMember: args.isMember ?? true,
      limit: args.limit ?? 50,
    },
  }),

  // ----- tickets -----
  'tickets.listKanban': (args): ParsedArgs => ({
    args: {
      viewMode: args.viewMode,
      stageName: args.stageName ?? '',
      limit: args.limit ?? 50,
      start: args.start ?? null,
      ...(args.columnType ? { columnType: args.columnType } : {}),
      ...(args.dir ? { dir: args.dir } : {}),
      ...(args.projectId ? { projectId: args.projectId } : {}),
      ...(args.boardId ? { boardId: args.boardId } : {}),
      ...(args.userId ? { userId: args.userId } : {}),
      ...(args.groupId ? { groupId: args.groupId } : {}),
      ...(args.filters ? { filters: args.filters } : {}),
      ...(args.formEntityValueFieldIds
        ? { formEntityValueFieldIds: args.formEntityValueFieldIds }
        : {}),
      ...(args.showOverdueOnly !== undefined
        ? { showOverdueOnly: args.showOverdueOnly }
        : {}),
      ...(args.overdueReferenceTime !== undefined
        ? { overdueReferenceTime: args.overdueReferenceTime }
        : {}),
      ...(args.excludeFlowSteps !== undefined
        ? { excludeFlowSteps: args.excludeFlowSteps }
        : {}),
    },
  }),
  'tickets.listTable': (args): ParsedArgs => ({
    args: {
      ...args,
      limit: Math.min(args.limit ?? 50, TICKET_PAGE_MAX),
      start: args.start ?? null,
    },
  }),
  'tickets.listByProject': (args): ParsedArgs => ({
    // The project list is gone; the table page scoped to one project is the same
    // rows, newest first and without archived tickets. A page rather than the
    // whole project, so it takes an optional cursor.
    args: {
      viewMode: 'project',
      projectId: args.projectId,
      limit: Math.min(args.limit ?? TICKET_PAGE_MAX, TICKET_PAGE_MAX),
      start: args.start ?? null,
    },
  }),
  'tickets.listByChannelInWindow': (args): ParsedArgs => ({
    args: {
      channelId: args.channelId,
      createdAtStart: args.createdAtStart,
      createdAtEnd: args.createdAtEnd,
      isMember: args.isMember ?? true,
    },
  }),
  'tickets.listActivitiesForTickets': (args): ParsedArgs => ({
    args: {
      ticketIds: args.ticketIds,
      limit: args.limit ?? 50,
      start: args.start ?? null,
    },
  }),
  'tickets.getMailbox': (args): ParsedArgs => ({
    args: { isMember: true, ...args },
  }),
  'tickets.createSubTicket': (args): ParsedArgs => ({
    args: {
      subTicketId: args.subTicketId,
      mappingId: args.mappingId,
      ticketId: args.ticketId,
      title: args.title,
      ...(args.description ? { description: args.description } : {}),
      ...(args.conversationId ? { conversationId: args.conversationId } : {}),
      timestamp: now(),
    },
  }),
  'tickets.updateSubTicket': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'tickets.update': (args): ParsedArgs => ({
    args: { ...args, updatedAt: now() },
  }),
  'tickets.assign': (args): ParsedArgs => ({
    args: {
        ticketId: args.ticketId,
        assignedTo: args.assignedTo,
        timestamp: now(),
      },
  }),
  'tickets.archive': (args): ParsedArgs => ({
    args: { id: args.id, updatedAt: now() },
  }),
  'tickets.setStageEta': (args): ParsedArgs => ({
    args: { ...args, updatedAt: now() },
  }),
  'tickets.acknowledgeEtaRisk': (args): ParsedArgs => ({
    args: {
      ticketId: args.ticketId,
      expectedFingerprint: args.expectedFingerprint,
      reason: args.reason,
      clientTimestamp: now(),
    },
  }),
  'tickets.addTag': (args): ParsedArgs => ({
    args: {
        ticketId: args.ticketId,
        projectId: args.projectId,
        tagName: args.tagName,
        tagId: newId(),
        projectTagId: newId(),
        mappingId: newId(),
      },
  }),
  'tickets.addReference': (args): ParsedArgs => ({
    args: {
      sourceTicketId: args.sourceTicketId,
      targetTicketId: args.targetTicketId,
      relationType: args.relationType,
      referenceId: newId(),
      timestamp: now(),
    },
  }),
  'tickets.updateReference': (args): ParsedArgs => ({
    args: { id: args.id, relationType: args.relationType, timestamp: now() },
  }),
  'tickets.upsertStageRequest': (args): ParsedArgs => ({
    args: { ...args, updatedAt: now() },
  }),
  'tickets.transitionStage': (args): ParsedArgs => ({
    args: {
      ticketId: args.ticketId,
      toStageName: args.toStageName,
      ...(args.formValuesJson ? { formValuesJson: args.formValuesJson } : {}),
      now: now(),
    },
  }),
  'tickets.setMailboxState': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'tickets.setMailboxStarred': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),

  // ----- userGroups -----
  'userGroups.getMany': (args): ParsedArgs => ({
    args: { groupIds: Array.isArray(args.groupIds) ? args.groupIds : [] },
  }),
  'userGroups.search': (args): ParsedArgs => {
    const needle = String(args.query ?? '').trim().toLowerCase();
    const limit: number | undefined = args.limit ?? undefined;
    return {
      args: {},
      mapResult: (data) => {
        const matches = (data as Array<{ name: string; alias?: string | null }>).filter(
          (group) =>
            group.name.toLowerCase().includes(needle) ||
            (group.alias ?? '').toLowerCase().includes(needle),
        );
        return limit === undefined ? matches : matches.slice(0, limit);
      },
    };
  },
  'userGroups.update': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'userGroups.deactivate': (args): ParsedArgs => ({
    args: { userGroupId: args.userGroupId, timestamp: now() },
  }),
  'userGroups.reactivate': (args): ParsedArgs => ({
    args: { userGroupId: args.userGroupId, timestamp: now() },
  }),
  'userGroups.addUsers': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'userGroups.updateAssignmentConfig': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),
  'userGroups.toggleAutoRotation': (args): ParsedArgs => ({
    args: { ...args, timestamp: now() },
  }),

  // ----- workspace -----
  'workspace.createLink': (args): ParsedArgs => ({
    args: { ...args, createdAt: now(), updatedAt: now() },
  }),
  'workspace.updateLink': (args): ParsedArgs => ({
    args: { ...args, updatedAt: now() },
  }),
  'workspace.shareLink': (args): ParsedArgs => ({
    args: { ...args, createdAt: now() },
  }),
  'workspace.createSdlcTrack': (args): ParsedArgs => {
    const trackId = newId();
    return {
      args: {
        id: trackId,
        linkId: newId(),
        channelId: args.channelId,
        name: args.name,
        ...(args.description !== undefined ? { description: args.description } : {}),
        timestamp: now(),
      },
      generated: { trackId },
    };
  },
  'workspace.updateSdlcTrack': (args): ParsedArgs => ({
    args: { timestamp: now(), ...args },
  }),
  'workspace.createClassificationMapping': (args): ParsedArgs => ({
    args: { ...args, createdAt: now() },
  }),
};

/**
 * The message-body arguments whose mention shorthand (`@Name[userId]`) is expanded to
 * mention markup before the operation's parser runs (see `mentions.ts`), by operation id.
 *
 * Also served by `GET /encryption-rules`: a client that encrypts one of these fields by a
 * manifest rule expands it itself first, since ciphertext is passed through unexpanded.
 */
export const MENTION_FIELDS: Readonly<Record<string, readonly string[]>> = {
  'conversations.create': ['content'],
  'messages.send': ['content'],
  'messages.update': ['content'],
  'messages.schedule': ['content'],
  'messages.editScheduled': ['content'],
};

function withMentionsExpanded(op: string, args: Record<string, unknown>): Record<string, unknown> {
  const fields = Object.prototype.hasOwnProperty.call(MENTION_FIELDS, op) ? MENTION_FIELDS[op] : undefined;
  if (!fields) return args;
  const expanded = { ...args };
  for (const field of fields) {
    if (field in expanded) expanded[field] = expandMentions(expanded[field]);
  }
  return expanded;
}

/**
 * Shape one operation's arguments for its target.
 *
 * An operation with no parser forwards what it was given, which is the common
 * case: most catalog operations take exactly the arguments the SDK exposes.
 */
export function parseArgs(op: string, args: unknown): ParsedArgs {
  const parser = Object.prototype.hasOwnProperty.call(ARG_PARSERS, op)
    ? ARG_PARSERS[op]
    : undefined;
  const input = withMentionsExpanded(op, (args ?? {}) as Record<string, unknown>);
  if (!parser) return { args: input };
  try {
    return parser(input);
  } catch (err) {
    // A parser only throws when an argument it reshapes is missing or the wrong
    // shape — a caller mistake, not a server fault.
    throw new SdkApiError('validation_failed', `Invalid arguments for "${op}".`, { cause: err });
  }
}

export { newId, newIdMap, now };
