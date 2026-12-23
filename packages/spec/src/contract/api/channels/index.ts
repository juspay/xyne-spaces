import { route } from '../../../core/api-route.js';
import { unreadableFile } from '../../../core/unreadable-file.js';
import { unreadableString } from '../../../core/unreadable-string.js';
import { z } from 'zod';
import { claw } from './claw/index.js';
import { tagsConfig } from './tags-config/index.js';
import { aiRetrigger, classification, priorityClassification } from './classification/index.js';
import { desk } from './desk/index.js';
import { metrics } from './metrics/index.js';

// ─── Channel lookups and checks (/channels/...): dashboard login. ───────────────────────
// Creating a channel; names, ids, member lists and settings; starting a conversation (its
// first message, plain text today, and attachments). Nothing
// encrypted. DMs are not here.

const channelId = z.object({ channelId: z.string().min(1, 'channelId is required') });
const deskApp = z.object({
  id: z.string(),
  displayName: z.string(),
  externalIdentifier: z.string().nullable(),
  packageName: z.string().nullable(),
  isActive: z.boolean(),
});
/** A mention candidate: a user or a group (told apart by `type`). */
const mentionResult = z.union([
  z.object({ id: z.string(), name: z.string(), email: z.string(), picture: z.string().nullable(), type: z.literal('user') }),
  z.object({
    id: z.string(),
    name: z.string(),
    alias: z.string().nullable(),
    description: z.string().nullable(),
    memberCount: z.number(),
    type: z.literal('group'),
  }),
]);

/** `/channels`: channel lookups and checks, and a channel's tags config. Key order is the mount order. */
export const channels = route('/channels', {
  claw,
  /**
   * Creates a channel, desk or DM: 201 with the channel, or 200 when the DM already exists. The
   * handler checks every field itself (its own 400s, with the old messages).
   */
  create: {
    method: 'POST',
    path: '',
    body: z.object({
      scopeType: z.unknown().optional(),
      scopeId: z.unknown().optional(),
      name: z.unknown().optional(),
      description: z.unknown().optional(),
      visibility: z.unknown().optional(),
      projectId: z.unknown().optional(),
      participants: z.unknown().optional(),
      type: z.unknown().optional(),
      assigneeUserGroupId: z.unknown().optional(),
      deskType: z.unknown().optional(),
      dlEmail: z.unknown().optional(),
      slackChannelId: z.unknown().optional(),
      installedAppId: z.unknown().optional(),
      boardId: z.unknown().optional(),
      callConnectionId: z.unknown().optional(),
      callRoutingKeys: z.unknown().optional(),
      callIsDefault: z.unknown().optional(),
    }),
    response: z.record(z.string(), z.unknown()),
  },
  checkDuplicate: {
    method: 'POST',
    path: '/check-duplicate',
    // `projectId` is accepted for old clients; the check is workspace-wide.
    body: z.object({ name: z.string().min(1, 'Name is required'), projectId: z.string().optional() }),
    response: z.object({ isDuplicate: z.boolean(), name: z.string(), projectId: z.string().optional() }),
  },
  /** Users and groups to mention: `q` is at least one character; `limit` max 15 (default 10); `types` is `users,groups`. */
  search: {
    method: 'GET',
    path: '/search',
    query: z.object({
      q: z.string().refine((value) => value.trim().length >= 1, 'Search query (q) is required and must be at least 1 character'),
      limit: z.string().optional(),
      types: z.string().optional(),
    }),
    response: z.object({
      results: z.array(mentionResult),
      total: z.number(),
      query: z.string(),
      limit: z.number(),
      types: z.array(z.string()),
    }),
  },
  memberCounts: {
    method: 'POST',
    path: '/member-counts',
    body: z.object({ channelIds: z.array(z.string()).max(10000, 'channelIds exceeds the maximum of 10000') }),
    response: z.object({ success: z.literal(true), data: z.object({ counts: z.record(z.string(), z.number()) }) }),
  },
  /** Channels the caller can publish docs to (default and document scope; no DMs). */
  publishTargets: {
    method: 'GET',
    path: '/publish-targets',
    response: z.object({ channels: z.array(z.object({ id: z.string(), name: z.string(), projectId: z.string(), scopeType: z.string() })) }),
  },
  connectedEmail: {
    method: 'GET',
    path: '/:channelId/connected-email',
    params: channelId,
    response: z.object({
      email: z.string().nullable(),
      isConnected: z.boolean(),
      hasSource: z.boolean(),
      sourceType: z.string().nullable(),
      connectedLabel: z.string().nullable(),
      outboundConfigured: z.boolean(),
      deskApps: z.array(deskApp),
      googlePlayApps: z.array(deskApp),
    }),
  },
  emailAlias: {
    method: 'GET',
    path: '/:channelId/email-alias',
    params: channelId,
    response: z.object({
      emailAlias: z.string().nullable(),
      configured: z.boolean(),
      isActive: z.boolean(),
      sourceType: z.string().nullable(),
      mailboxEmail: z.string().nullable(),
    }),
  },
  vespaParticipants: {
    method: 'GET',
    path: '/:channelId/vespa-participants',
    params: channelId,
    response: z.object({ success: z.literal(true), data: z.object({ userIds: z.array(z.string()) }) }),
  },
  members: {
    method: 'GET',
    path: '/:channelId/members',
    params: channelId,
    response: z.object({ success: z.literal(true), data: z.object({ members: z.array(z.object({ id: z.string(), name: z.string() })) }) }),
  },
  /** Whether the caller may link boards to this channel (a UI gate; the ACL still enforces). */
  canLinkBoards: {
    method: 'GET',
    path: '/:channelId/can-link-boards',
    params: channelId,
    response: z.object({ success: z.literal(true), data: z.object({ canLinkBoards: z.boolean() }) }),
  },
  shareAgentStatus: {
    method: 'GET',
    path: '/:channelId/share-agent-conversation/status',
    params: channelId,
    query: z.object({
      agentSlug: z.string().min(1, 'agentSlug is required'),
      sourceConversationId: z.string().min(1, 'sourceConversationId is required'),
      activePathTipMessageId: z.string().optional(),
    }),
    response: z.object({
      previouslyShared: z.boolean(),
      lastSharedAt: z.string().nullable(),
      hasNewSinceLastShare: z.boolean(),
      agentInChannel: z.boolean(),
      canAddAgent: z.boolean(),
      agentInstalled: z.boolean(),
      channelVisibility: z.string(),
      channelScopeType: z.string(),
    }),
  },
  /** Shares an agent conversation into the channel: 201 with the share result. The handler checks agentSlug/sourceConversationId itself (its own 400). */
  shareAgentConversation: {
    method: 'POST',
    path: '/:channelId/share-agent-conversation',
    params: channelId,
    body: z.object({
      agentSlug: z.unknown().optional(),
      sourceConversationId: z.unknown().optional(),
      addAgentConfirmed: z.unknown().optional(),
      reShareConfirmed: z.unknown().optional(),
      shareOperationId: z.unknown().optional(),
      note: z.unknown().optional(),
      /** The sealed messages' text, as the sharer's browser opened it. */
      contents: z.array(z.object({ id: z.string(), text: unreadableString() })).optional(),
    }),
    response: z.object({
      conversationId: z.string(),
      messageId: z.string(),
      sharedMessageCount: z.number(),
      agentAdded: z.boolean(),
      reusedExisting: z.boolean(),
    }),
  },
  /**
   * Starts a conversation (thread) in the channel, with optional attachments (multipart: `files`,
   * `thumbnails`). 201 with the conversation; a bot command answers 201 with the bot execution or
   * 400 with the parse error. The handler checks the fields itself (its own 400s).
   */
  createConversation: {
    method: 'POST',
    path: '/:channelId/conversations',
    params: z.object({ channelId: z.string() }),
    body: z.object({
      content: z.unknown().optional(),
      msgType: z.unknown().optional(),
      visibleTo: z.unknown().optional(),
      fileMetadata: z.unknown().optional(),
      files: unreadableFile(),
      thumbnails: unreadableFile(),
    }),
    // The message text is sealed: `initialMessage.content` for a conversation, `content` for a bot command's trigger message.
    response: z
      .object({
        content: unreadableString().optional(),
        initialMessage: z.object({ content: unreadableString() }).catchall(z.unknown()).optional(),
      })
      .catchall(z.unknown()),
  },
  tagsConfig,
  desk,
  metrics,
  classification,
  priorityClassification,
  aiRetrigger,
});
