import { api } from '@xyne/spec';
import { appPermission } from '@/apps/access';
import { checkBotMessageDelete } from '@/apps/core/botMessageDelete';
import { deleteConversationMessage } from '@/apps/core/conversationUtils';
import { slackChannel, slackError, slackHandle } from '@/apps/platform-adapters/slack/access';
import { transformDeleteResponse } from '@/apps/platform-adapters/slack/response-transformers/chat';
import { controller } from '@/framework/api';
import { postSlackEphemeral, postSlackMessage, updateSlackMessage } from './chat.controller';
import {
  openSlackConversation,
  slackAuthTest,
  slackConversationsHistory,
  slackConversationsInfo,
  slackConversationsList,
  slackConversationsReplies,
  slackUsergroupsList,
  slackUsersConversations,
  slackUsersInfo,
  slackUsersLookupByEmail,
} from './reads.controller';

// ─── The Slack-compatible API (/apps/slack/...), bot token ─────────────────────
// Each controller runs in slackHandle, so an unexpected error is Slack's `internal_error`.
// The routes file's Slack group answers a bad request the Slack way (`invalid_arguments`).
// Reads take GET (query) and POST (body), as Slack answers both: one controller per method.

// ─── Writes ─────────────────────────────────────────────────────────────────────

/** Same check as the native chat/deleteMessage (core/botMessageDelete), Slack's answers. */
export const slackChatDelete = controller(
  api.apps.slack.chatDelete,
  { checks: { permission: appPermission('chat:delete'), channel: slackChannel() }, parent: { kind: 'message', from: 'body.ts' } },
  ({ body, user, access }) =>
    slackHandle(async () => {
      const userId = user?.id ?? '';
      const channelId = access.channel.channelId;
      const check = await checkBotMessageDelete(body.ts, channelId, userId);
      if (!check.ok) {
        throw slackError(check.reason === 'not_own' ? 'cant_delete_message' : 'message_not_found');
      }
      if (check.alreadyDeleted) {
        return { ok: true as const, channel: channelId, ts: body.ts };
      }
      const result = await deleteConversationMessage(body.ts, userId);
      return transformDeleteResponse(result, channelId);
    }),
);

/**
 * `text` encrypted by the ingress proxy: the content is built by the encryption service
 * (chatWrite.ts). Plain `text` takes the old transformers, unchanged.
 */
export const slackChatPostMessage = controller(
  api.apps.slack.chatPostMessage,
  { checks: { permission: appPermission('chat:write'), channel: slackChannel() }, parent: { kind: 'channel', from: 'access.channel.channelId' } },
  ({ body, user, app, access, derived }) =>
    slackHandle(() => postSlackMessage({ body, user, app, channel: access.channel, textFacts: derived?.fields.text, partFacts: { blocks: derived?.fields.blocks, attachments: derived?.fields.attachments } })),
);

export const slackChatPostEphemeral = controller(
  api.apps.slack.chatPostEphemeral,
  { checks: { permission: appPermission('chat:write'), channel: slackChannel() }, parent: { kind: 'channel', from: 'access.channel.channelId' } },
  ({ body, user, app, access, derived }) =>
    slackHandle(() => postSlackEphemeral({ body, user, app, channel: access.channel, textFacts: derived?.fields.text, partFacts: { blocks: derived?.fields.blocks, attachments: derived?.fields.attachments } })),
);

export const slackChatUpdate = controller(
  api.apps.slack.chatUpdate,
  { checks: { permission: appPermission('chat:write'), channel: slackChannel() }, parent: { kind: 'message', from: 'body.ts' } },
  ({ body, user, app, access, derived }) =>
    slackHandle(() => updateSlackMessage({ body, user, app, channel: access.channel, textFacts: derived?.fields.text, partFacts: { blocks: derived?.fields.blocks, attachments: derived?.fields.attachments } })),
);

// ─── Reads ──────────────────────────────────────────────────────────────────────

export const slackAuthTestGet = controller(api.apps.slack.authTestGet, { parent: { kind: 'workspace' } }, ({ user, app }) => slackHandle(() => slackAuthTest({ user, app })));
export const slackAuthTestPost = controller(api.apps.slack.authTestPost, { parent: { kind: 'workspace' } }, ({ user, app }) => slackHandle(() => slackAuthTest({ user, app })));

// conversations.history / .replies answer stored messages: their contract opens the sealed text.
export const slackConversationsHistoryGet = controller(
  api.apps.slack.conversationsHistoryGet,
  { checks: { permission: appPermission('channels:read'), channel: slackChannel('query') }, parent: { kind: 'channel', from: 'access.channel.channelId' } },
  ({ query, access }) => slackHandle(() => slackConversationsHistory({ channel: access.channel, args: query })),
);
export const slackConversationsHistoryPost = controller(
  api.apps.slack.conversationsHistoryPost,
  { checks: { permission: appPermission('channels:read'), channel: slackChannel('body') }, parent: { kind: 'channel', from: 'access.channel.channelId' } },
  ({ body, access }) => slackHandle(() => slackConversationsHistory({ channel: access.channel, args: body })),
);
export const slackConversationsRepliesGet = controller(
  api.apps.slack.conversationsRepliesGet,
  { checks: { permission: appPermission('channels:read'), channel: slackChannel('query') }, parent: { kind: 'channel', from: 'access.channel.channelId' } },
  ({ query, access }) => slackHandle(() => slackConversationsReplies({ channel: access.channel, args: query })),
);
export const slackConversationsRepliesPost = controller(
  api.apps.slack.conversationsRepliesPost,
  { checks: { permission: appPermission('channels:read'), channel: slackChannel('body') }, parent: { kind: 'channel', from: 'access.channel.channelId' } },
  ({ body, access }) => slackHandle(() => slackConversationsReplies({ channel: access.channel, args: body })),
);

export const slackConversationsInfoGet = controller(
  api.apps.slack.conversationsInfoGet,
  { checks: { permission: appPermission('channels:read'), channel: slackChannel('query') }, parent: { kind: 'channel', from: 'access.channel.channelId' } },
  ({ access }) => slackHandle(() => slackConversationsInfo({ channel: access.channel })),
);
export const slackConversationsInfoPost = controller(
  api.apps.slack.conversationsInfoPost,
  { checks: { permission: appPermission('channels:read'), channel: slackChannel('body') }, parent: { kind: 'channel', from: 'access.channel.channelId' } },
  ({ access }) => slackHandle(() => slackConversationsInfo({ channel: access.channel })),
);

export const slackConversationsListGet = controller(
  api.apps.slack.conversationsListGet,
  { checks: { permission: appPermission('channels:read') }, parent: { kind: 'workspace' } },
  ({ query }) => slackHandle(() => slackConversationsList(query)),
);
export const slackConversationsListPost = controller(
  api.apps.slack.conversationsListPost,
  { checks: { permission: appPermission('channels:read') }, parent: { kind: 'workspace' } },
  ({ body }) => slackHandle(() => slackConversationsList(body)),
);

export const slackConversationsOpen = controller(
  api.apps.slack.conversationsOpen,
  { checks: { permission: appPermission('im:write') }, parent: { kind: 'workspace' } },
  ({ body, user, app }) => slackHandle(() => openSlackConversation({ body, user, app })),
);

export const slackUsersInfoGet = controller(
  api.apps.slack.usersInfoGet,
  { checks: { permission: appPermission('users:read') }, parent: { kind: 'user', from: 'query.user' } },
  ({ query }) => slackHandle(() => slackUsersInfo(query)),
);
export const slackUsersInfoPost = controller(
  api.apps.slack.usersInfoPost,
  { checks: { permission: appPermission('users:read') }, parent: { kind: 'user', from: 'body.user' } },
  ({ body }) => slackHandle(() => slackUsersInfo(body)),
);

export const slackUsersLookupByEmailGet = controller(
  api.apps.slack.usersLookupByEmailGet,
  { checks: { permission: appPermission('users:read') }, parent: { kind: 'workspace' } },
  ({ query, user, app }) => slackHandle(() => slackUsersLookupByEmail({ args: query, user, app })),
);
export const slackUsersLookupByEmailPost = controller(
  api.apps.slack.usersLookupByEmailPost,
  { checks: { permission: appPermission('users:read') }, parent: { kind: 'workspace' } },
  ({ body, user, app }) => slackHandle(() => slackUsersLookupByEmail({ args: body, user, app })),
);

export const slackUsersConversationsGet = controller(
  api.apps.slack.usersConversationsGet,
  { checks: { permission: appPermission('channels:read') }, parent: { kind: 'workspace' } },
  ({ query, user, app }) => slackHandle(() => slackUsersConversations({ args: query, user, app })),
);
export const slackUsersConversationsPost = controller(
  api.apps.slack.usersConversationsPost,
  { checks: { permission: appPermission('channels:read') }, parent: { kind: 'workspace' } },
  ({ body, user, app }) => slackHandle(() => slackUsersConversations({ args: body, user, app })),
);

export const slackUsergroupsListGet = controller(
  api.apps.slack.usergroupsListGet,
  { checks: { permission: appPermission('usergroups:read') }, parent: { kind: 'workspace' } },
  ({ query }) => slackHandle(() => slackUsergroupsList(query)),
);
export const slackUsergroupsListPost = controller(
  api.apps.slack.usergroupsListPost,
  { checks: { permission: appPermission('usergroups:read') }, parent: { kind: 'workspace' } },
  ({ body }) => slackHandle(() => slackUsergroupsList(body)),
);
