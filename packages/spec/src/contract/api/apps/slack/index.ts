import { defineRoute, route, type RouteContract } from '../../../../core/api-route.js';
import { unreadableFile } from '../../../../core/unreadable-file.js';
import { z } from 'zod';
import { derive } from '../../../../core/extractors.js';
import { hasJsonContent, hasText, unreadableJson, unreadableString, type UnreadableString } from '../../../../core/unreadable-string.js';

// ─── Slack-compatible Xyne Apps API (/apps/slack/...) ─────────────────────────
// Same actions as the native /apps/chat API, in Slack's wire format, for bots written agains
// a Slack SDK: Slack argument names (`channel`, `ts`), and every answer is HTTP 200 with
// `ok: true | false` (an error is `{ ok: false, error: '<slack_code>' }`).

/**
 * chat.delete's arguments. `channel` is a channel id, `#name`, or a user id (the bot's DM);
 * it is optional here so that a missing one gets Slack's `channel_not_found` from the channel
 * check, as before, rather than `invalid_arguments`. `ts` is the message id.
 */
export const appsSlackChatDeleteBodySchema = z.object({
  channel: z.string().optional(),
  ts: z.string().min(1, 'ts is required'),
});

/** chat.delete's success answer. */
export const appsSlackChatDeleteResponseSchema = z.object({
  ok: z.literal(true),
  channel: z.string(),
  ts: z.string(),
});

// ─── chat.postMessage / chat.postEphemeral / chat.update ──────────────────────
// Slack SDKs send JSON or form-encoded bodies: booleans and arrays may arrive as strings.

function parseJsonString(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

const slackBoolean = z.preprocess((value) => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}, z.boolean().optional());
/**
 * Slack `blocks` / `attachments`: sent as one unreadable JSON string (unreadableJson), since their
 * text becomes the stored message. The handler holds the JSON text unreadable and reads it only
 * through facts (slackPartFacts); compose builds the content.
 */
const slackPart = unreadableJson(z.array(z.any())).optional();
const slackRecord = z.preprocess(parseJsonString, z.record(z.string(), z.unknown()).optional());
const slackOptionalString = z
  .string()
  .nullable()
  .optional()
  .transform((value) => value ?? undefined);

const hasContent = (data: { text?: UnreadableString; blocks?: UnreadableString; attachments?: UnreadableString }): boolean =>
  hasText(data.text) || hasJsonContent(data.blocks) || hasJsonContent(data.attachments);
const contentRequired = { message: 'Either text, blocks, or attachments is required', path: ['text'] };

/**
 * The facts asked of Slack-format `text`: every Slack id it mentions (also inside a serialised
 * Slack message JSON), looked up by the backend so the encryption service can build the conten
 * (compose botMessageContent), and its length for the `msg_too_long` check.
 */
const slackChatTextFacts = {
  slackMentionUserIds: derive.slackMentionUserIds,
  slackMentionGroupIds: derive.slackMentionGroupIds,
  slackMentionChannels: derive.slackMentionChannels,
  rawLength: derive.rawLength,
  emojiShortcodes: derive.emojiShortcodes,
} as const;

/**
 * The facts asked of a sealed `blocks` / `attachments` part (JSON): the Slack ids and legacy
 * handles it mentions (also inside rich_text elements), its custom emoji shortcodes and its length,
 * for the same lookups and checks as `text`.
 */
export const slackPartFacts = {
  slackMentionUserIds: derive.slackMentionUserIds,
  slackMentionGroupIds: derive.slackMentionGroupIds,
  slackMentionChannels: derive.slackMentionChannels,
  slackMentionTokens: derive.slackMentionTokens,
  blockKitUserIds: derive.blockKitUserIds,
  blockKitGroupIds: derive.blockKitGroupIds,
  emojiShortcodes: derive.emojiShortcodes,
  rawLength: derive.rawLength,
} as const;

// `channel` is optional in the bodies: a missing one gets channel_not_found from the channel check.
const postFields = {
  channel: z.string().optional(),
  /** Encrypted by the ingress transit proxy (MASTER_DEK). */
  text: unreadableString().optional(),
  blocks: slackPart,
  attachments: slackPart,
  thread_ts: slackOptionalString,
  mrkdwn: slackBoolean.default(true),
  metadata: slackRecord,
  username: slackOptionalString,
};

export const appsSlackChatPostMessageBodySchema = z.object(postFields).refine(hasContent, contentRequired);
export const appsSlackChatPostEphemeralBodySchema = z
  .object({ ...postFields, user: z.string().min(1, 'user is required') })
  .refine(hasContent, contentRequired);
export const appsSlackChatUpdateBodySchema = z
  .object({
    channel: z.string().optional(),
    ts: z.string().min(1, 'ts is required'),
    text: unreadableString().optional(),
    blocks: slackPart,
    attachments: slackPart,
  })
  .refine(hasContent, contentRequired);

/**
 * The reads' answers carry more than `ok` (channel, members, profile…): only `ok` is checked,
 * and the rest goes out as the controller built it (a loose object, so nothing is removed).
 * Typed as `{ ok: true }`, so any Slack answer type with `ok: true` fits.
 */
const slackOk: z.ZodType<{ ok: true }> = z.looseObject({ ok: z.literal(true) });

/**
 * chat.postMessage's answer. As Slack does, it echoes the bot's own `text` back: an
 * `unreadableString()` field, which the controller hands back as it holds it (an
 * UnreadableString) and the backend opens only as the answer goes out, re-encrypted for the
 * caller when it is ciphertext.
 */
const slackChatPostMessageResponse = z.object({
  ok: z.literal(true),
  channel: z.string(),
  ts: z.string(),
  message: z.object({
    type: z.literal('message'),
    subtype: z.literal('bot_message'),
    ts: z.string(),
    bot_id: z.string(),
    text: unreadableString(),
    username: z.string().optional(),
  }),
});

/** chat.postEphemeral's answer: `message_ts`, not `ts` (the value names no stored row). */
const slackChatPostEphemeralResponse = z.object({ ok: z.literal(true), message_ts: z.string() });

/** chat.update's answer: the bot's own `text` echoed back, as for chat.postMessage. */
const slackChatUpdateResponse = z.object({
  ok: z.literal(true),
  channel: z.string(),
  ts: z.string(),
  text: unreadableString(),
  message: z.object({ text: unreadableString(), user: z.string() }),
});

// ─── Slack-compatible reads (auth, conversations, users, usergroups) ──────────
// Each method answers GET (arguments in the query) and POST (arguments in the body), as Slack
// does: one contract per method and verb, the same rules. Ids, names and profile data only.

const slackListLimit = z
  .union([z.number(), z.string()])
  .optional()
  .transform((val) => (val ? Number(val) : 100));

// ─── File uploads' arguments ──────────────────────────────────────────────────
// The fields the upload controllers read (apps/slack/files.controller.ts), each loose here: the
// controller checks them itself and answers a bad one Slack's `invalid_arguments` (HTTP 200),
// not a contract 400. Slack SDKs send JSON, form-encoded (every value a string, arrays and
// objects as JSON text) or, for files.upload, multipart. Any other field a Slack client sends
// (`token`, `team_id`, `alt_text`, `snippet_type`, `blocks`) is not read and is dropped.
const slackUploadArg = z.unknown().optional();

/** files.upload (v1): the text fields of the multipart form (the bytes are `file` / `files` parts), or a `content` snippet. */
const slackFilesUploadArgs = z.object({
  channels: slackUploadArg,
  initial_comment: slackUploadArg,
  thread_ts: slackUploadArg,
  title: slackUploadArg,
  filename: slackUploadArg,
  filetype: slackUploadArg,
  content: slackUploadArg,
  file: unreadableFile(),
  files: unreadableFile(),
});

/** files.getUploadURLExternal (v2 step 1). */
const slackFilesGetUploadURLExternalArgs = z.object({
  filename: slackUploadArg,
  length: slackUploadArg,
});

/** files.completeUploadExternal (v2 step 3): `files` is `[{ id, title? }]`, or that array as JSON text. */
const slackFilesCompleteUploadExternalArgs = z.object({
  files: slackUploadArg,
  channel_id: slackUploadArg,
  channels: slackUploadArg,
  initial_comment: slackUploadArg,
  thread_ts: slackUploadArg,
});

const conversationsInfoArgs = z.object({ channel: z.string().min(1, 'channel is required') });
const conversationsListArgs = z.object({ types: z.string().optional(), limit: slackListLimit, cursor: z.string().optional() });
const usersInfoArgs = z.object({ user: z.string().min(1, 'user is required') });
const usersLookupByEmailArgs = z.object({ email: z.string().email('email is required') });
const usersConversationsArgs = z.object({
  user: z.string().optional(),
  types: z.string().optional(),
  limit: slackListLimit,
  cursor: z.string().optional(),
  exclude_archived: slackBoolean.default(false),
  team_id: z.string().optional(),
});
const usergroupsListArgs = z.object({
  include_users: slackBoolean.default(false),
  include_disabled: slackBoolean.default(false),
  include_count: slackBoolean.default(true),
  team_id: z.string().optional(),
});

/**
 * A Slack read method as its GET (query) and POST (body) contracts. Read args are plain (never
 * `unreadableString()`), so the POST needs no `facts`. While `A` is generic the compiler canno
 * see that, so the body is passed widened and the contract is typed with `A`; the API table's
 * test (routeSpecProblems) still checks every contract's encrypted fields at run time.
 */
function slackRead<A extends z.ZodType, P extends string>(path: P, args: A) {
  return {
    get: defineRoute({ method: 'GET', path, query: args, response: slackOk }),
    post: defineRoute({ method: 'POST', path, body: args as z.ZodType, response: slackOk }) as unknown as RouteContract<
      'POST',
      P,
      undefined,
      undefined,
      A,
      typeof slackOk,
      undefined
    >,
  };
}

/**
 * conversations.history / conversations.replies: stored messages, whose `text` (the message's
 * content) and files' names are sealed, opened as the answer goes out.
 */
const slackStoredFile = z.object({
  id: z.string(),
  name: unreadableString(),
  title: unreadableString(),
  filetype: z.string(),
  size: z.number(),
  mimetype: z.string(),
  url_private: z.string(),
  permalink: z.string(),
});
const slackStoredMessage = z.object({
  type: z.literal('message'),
  ts: z.string(),
  user: z.string().optional(),
  text: unreadableString(),
  thread_ts: z.string().nullable().optional(),
  files: z.array(slackStoredFile).optional(),
});
const slackStoredMessages = z.object({
  ok: z.literal(true),
  messages: z.array(slackStoredMessage),
  has_more: z.boolean(),
  response_metadata: z.object({ next_cursor: z.string() }).optional(),
});
const conversationsHistoryArgs = z.object({ channel: z.string().min(1, 'channel is required'), limit: slackListLimit, cursor: z.string().optional() });
const conversationsRepliesArgs = z.object({
  channel: z.string().min(1, 'channel is required'),
  ts: z.string().min(1, 'ts is required'),
  limit: slackListLimit,
  cursor: z.string().optional(),
});

/** slackRead for the stored-message reads: the same GET / POST pair, with their answer. */
function slackMessagesRead<A extends z.ZodType, P extends string>(path: P, args: A) {
  return {
    get: defineRoute({ method: 'GET', path, query: args, response: slackStoredMessages }),
    post: defineRoute({ method: 'POST', path, body: args as z.ZodType, response: slackStoredMessages }) as unknown as RouteContract<
      'POST',
      P,
      undefined,
      undefined,
      A,
      typeof slackStoredMessages,
      undefined
    >,
  };
}

const authTest = slackRead('/auth.test', z.object({}));
const conversationsHistory = slackMessagesRead('/conversations.history', conversationsHistoryArgs);
const conversationsReplies = slackMessagesRead('/conversations.replies', conversationsRepliesArgs);
const conversationsInfo = slackRead('/conversations.info', conversationsInfoArgs);
const conversationsList = slackRead('/conversations.list', conversationsListArgs);
const usersInfo = slackRead('/users.info', usersInfoArgs);
const usersLookupByEmail = slackRead('/users.lookupByEmail', usersLookupByEmailArgs);
const usersConversations = slackRead('/users.conversations', usersConversationsArgs);
const usergroupsList = slackRead('/usergroups.list', usergroupsListArgs);

/** `/apps/slack`: the Slack-compatible API for bots. Key order is the mount order. */
export const slack = route('/slack', {
  chatDelete: {
    method: 'POST',
    path: '/chat.delete',
    body: appsSlackChatDeleteBodySchema,
    response: appsSlackChatDeleteResponseSchema,
  },
  chatPostMessage: {
    method: 'POST',
    path: '/chat.postMessage',
    body: appsSlackChatPostMessageBodySchema,
    sourceToDerived: { text: slackChatTextFacts, blocks: slackPartFacts, attachments: slackPartFacts },
    response: slackChatPostMessageResponse,
  },
  chatPostEphemeral: {
    method: 'POST',
    path: '/chat.postEphemeral',
    body: appsSlackChatPostEphemeralBodySchema,
    sourceToDerived: { text: slackChatTextFacts, blocks: slackPartFacts, attachments: slackPartFacts },
    response: slackChatPostEphemeralResponse,
  },
  chatUpdate: {
    method: 'POST',
    path: '/chat.update',
    body: appsSlackChatUpdateBodySchema,
    sourceToDerived: { text: slackChatTextFacts, blocks: slackPartFacts, attachments: slackPartFacts },
    response: slackChatUpdateResponse,
  },
  authTestGet: authTest.get,
  authTestPost: authTest.post,
  conversationsHistoryGet: conversationsHistory.get,
  conversationsHistoryPost: conversationsHistory.post,
  conversationsRepliesGet: conversationsReplies.get,
  conversationsRepliesPost: conversationsReplies.post,
  conversationsInfoGet: conversationsInfo.get,
  conversationsInfoPost: conversationsInfo.post,
  conversationsListGet: conversationsList.get,
  conversationsListPost: conversationsList.post,
  /** conversations.open: POST only. `users` (comma-separated) or `channel`. */
  conversationsOpen: {
    method: 'POST',
    path: '/conversations.open',
    body: z
      .object({ users: z.string().optional(), channel: z.string().optional(), return_im: slackBoolean })
      .refine((data) => !!data.users || !!data.channel, { message: 'users or channel is required', path: ['users'] }),
    response: slackOk,
  },
  usersInfoGet: usersInfo.get,
  usersInfoPost: usersInfo.post,
  usersLookupByEmailGet: usersLookupByEmail.get,
  usersLookupByEmailPost: usersLookupByEmail.post,
  usersConversationsGet: usersConversations.get,
  usersConversationsPost: usersConversations.post,
  usergroupsListGet: usergroupsList.get,
  usergroupsListPost: usergroupsList.post,
  // ─── File uploads (files.upload, and v2's three steps) ─────────────────────────
  // Moved as they were: the controller writes every answer itself (`stream`), each HTTP 200
  // with Slack's `{ ok, ... }` JSON, except the binary step's plain-text `OK`.
  /**
   * POST /apps/slack/_upload/:fileId: v2 step 2, the file's bytes (the raw body, any Content-Type,
   * up to 50mb) for a `file_id` that files.getUploadURLExternal issued. Answers plain-text `OK`.
   */
  filesUploadBinary: {
    method: 'POST',
    path: '/_upload/:fileId',
    params: z.object({ fileId: z.string() }),
    response: z.never(),
    stream: true,
  },
  /**
   * POST /apps/slack/files.upload: v1, multipart (`file`, up to 10 `files`) or a text `content`
   * snippet, posted as a bot message in `channels`' first channel. Arguments checked by the
   * controller (`invalid_arguments`).
   */
  filesUpload: {
    method: 'POST',
    path: '/files.upload',
    body: slackFilesUploadArgs,
    response: z.never(),
    stream: true,
  },
  /** POST /apps/slack/files.getUploadURLExternal: v2 step 1, `filename` and `length`; answers `upload_url` and `file_id`. */
  filesGetUploadURLExternal: {
    method: 'POST',
    path: '/files.getUploadURLExternal',
    body: slackFilesGetUploadURLExternalArgs,
    response: z.never(),
    stream: true,
  },
  /** POST /apps/slack/files.completeUploadExternal: v2 step 3, `files` (uploaded ids), optionally shared to a channel. */
  filesCompleteUploadExternal: {
    method: 'POST',
    path: '/files.completeUploadExternal',
    body: slackFilesCompleteUploadExternalArgs,
    response: z.never(),
    stream: true,
  },
});
