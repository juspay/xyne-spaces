import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { mutatorContracts } from '../../../mutators.js';
import { hasJsonContent, hasText, unreadableJson, unreadableString } from '../../../../core/unreadable-string.js';
import { slackPartFacts } from '../slack/index.js';
import { MESSAGE_DELIVERY } from '../../../types.js';
import { derive } from '../../../../core/extractors.js';

/**
 * The facts asked of a bot's Slack-format `text` (mrkdwn, `<@U…>` mentions): the Slack ids i
 * mentions. The backend looks them up and the encryption service builds the message HTML from
 * the encrypted text with them (compose template botMessageContent), so the backend never
 * parses, or reads, the text.
 */
const slackTextFacts = {
  slackMentionUserIds: derive.slackMentionUserIds,
  slackMentionGroupIds: derive.slackMentionGroupIds,
  slackMentionChannels: derive.slackMentionChannels,
  emojiShortcodes: derive.emojiShortcodes,
} as const;

/** A sealed flow card's facts: what is wrong with it (null when it is a valid flow), for the app's 400. */
const flowFacts = { flowErrors: derive.flowErrors } as const;

/** The custom emoji shortcodes of markdown content, which the markdown template inlines. */
const markdownFacts = { emojiShortcodes: derive.emojiShortcodes } as const;

/**
 * The facts of a message's content (mentions, `@channel` / `@here`, link preview, PR links, Mee
 * links, bot command): the same facts, under the same names, as the dashboard's
 * `conversations.send`, because both end in the same message insert job.
 */
const contentFacts = mutatorContracts['conversations.send'].sourceToDerived.content;

// ─── Route contracts (method, address, body, response) ────────────────────────
// The body schemas below were the chat controller's own (PostMessageBodySchema,
// UpdateMessageBodySchema); they live here now so the backend and bot SDKs share them.

/** `contentFormat` values; the backend's `ContentFormat` enum has the same ones. */
export const appsContentFormatSchema = z.enum(['markdown']);

const appsUploadedFileSchema = z.object({
  originalName: z.string(),
  fileName: z.string(),
  fileSize: z.number(),
  mimeType: z.string(),
  fileUrl: z.string(),
  thumbnailUrl: z.string().optional(),
});

/** Fields every chat message body has (postMessage, updateMessage). */
const appsChatMessageFields = {
  /**
   * Plain text or Slack BlockKit. Encrypted (the ingress transit proxy, MASTER_DEK): the
   * encryption service builds the message HTML from it (compose), the backend reads its facts.
   */
  text: unreadableString().optional(),
  /** Raw markdown (optional frontmatter), stored as-is. Encrypted by the ingress transit proxy (MASTER_DEK). */
  markdownText: unreadableString().optional(),
  /** Slack-style attachments: sent as one unreadable JSON string (unreadableJson). */
  attachments: unreadableJson(z.array(z.any())).optional(),
  /** Message metadata (e.g. hasAppActions, appId). */
  metadata: z.record(z.string(), z.unknown()).optional(),
  uploadedFiles: z.array(appsUploadedFileSchema).optional(),
  contentFormat: appsContentFormatSchema.optional(),
};

/** A v2 Flow UI definition as an app sends it (screenId and loadingComponentIds may be left out). */
export const appsFlowInputSchema = z.object({
  version: z.literal('2.0'),
  screenId: z.string().optional(),
  title: z.string().optional(),
  components: z.array(z.record(z.string(), z.any())).optional(),
  data: z.record(z.string(), z.unknown()).optional(),
  state: z.object({
    values: z.record(z.string(), z.unknown()),
    touched: z.record(z.string(), z.boolean()),
    errors: z.record(z.string(), z.string()),
    submitting: z.boolean(),
    submitted: z.boolean(),
    history: z.array(z.string()),
    loadingComponentIds: z.array(z.string()).optional(),
  }),
});

/**
 * postMessage's fields without its cross-field checks, for callers that add fields (the
 * internal S2S postAsUser route adds `userId`): zod cannot extend a schema that has refinements.
 */
export const appsChatPostMessageFields = {
  ...appsChatMessageFields,
  channelId: z.string().min(1, 'Channel ID is required').trim().optional(),
  channelName: z.string().min(1, 'Channel name is required').trim().optional(),
  conversationId: z.string().trim().optional(),
  /**
   * A v2 Flow UI card, sent as one unreadable JSON string (unreadableJson): checked by the `flowErrors` fact, built into the message by compose.
   */
  flow: unreadableJson(appsFlowInputSchema).optional(),
};

/** postMessage's cross-field checks, applied to any object schema with its fields. */
export function refineAppsChatPostMessage<S extends z.ZodObject<typeof appsChatPostMessageFields>>(schema: S) {
  return schema
    .refine(
      (data) => hasText(data.text) || hasText(data.markdownText) || hasJsonContent(data.flow) || hasJsonContent(data.attachments),
      { message: 'Either text, markdownText, flow, or attachments is required', path: ['text'] },
    )
    .refine((data) => !!data.channelId || !!data.channelName || !!data.conversationId, {
      message: 'Either channelId, channelName, or conversationId is required',
      path: ['channelId'],
    });
}

export const appsChatPostMessageBodySchema = refineAppsChatPostMessage(
  z.object({
    ...appsChatPostMessageFields,
    /** The one person who sees this card (a user id): only for a `flow` posted in a thread. */
    visibleTo: z.string().trim().min(1).optional(),
  }),
).refine((data) => !data.visibleTo || (!!data.flow && !!data.conversationId && !data.uploadedFiles?.length), {
  message: 'visibleTo needs a flow and a conversationId, and takes no files',
  path: ['visibleTo'],
});

/**
 * postEphemeral's body: postMessage's fields plus `user` (the single recipient) and
 * `messageDelivery` (EPHEMERAL renders a card; OPENSCREEN opens the flow as a popup).
 */
export const appsChatPostEphemeralBodySchema = refineAppsChatPostMessage(
  z.object({
    ...appsChatPostMessageFields,
    user: z.string().min(1, 'user is required').trim(),
    messageDelivery: z.enum(MESSAGE_DELIVERY).default('EPHEMERAL'),
  }),
).refine(
  // A popup renders a screen; there is nothing to show without one. Rejecting here gives the
  // app a 400 it can act on, instead of a 201 and an empty dialog for the recipient.
  (data) => data.messageDelivery !== 'OPENSCREEN' || !!data.flow,
  { message: 'flow is required when messageDelivery is OPENSCREEN', path: ['flow'] },
);

/** What postEphemeral answers: delivery is best-effort, nothing is stored. */
export const appsChatPostEphemeralResponseSchema = z.object({
  messageId: z.string(),
  channelId: z.string(),
  conversationId: z.string().nullable(),
  visibleTo: z.string(),
  messageDelivery: z.enum(MESSAGE_DELIVERY),
  ephemeral: z.literal(true),
  delivery: z.literal('best-effort'),
});

export const appsChatUpdateMessageBodySchema = z
  .object({
    ...appsChatMessageFields,
    messageId: z.string().min(1, 'Message ID is required').trim(),
    channelId: z.string().optional(),
    channelName: z.string().trim().optional(),
    /** A v2 Flow UI definition, sent as one unreadable JSON string (unreadableJson). */
    flowJSON: unreadableJson(z.record(z.string(), z.unknown())).optional(),
  })
  .refine(
    (data) => hasText(data.text) || hasText(data.markdownText) || hasJsonContent(data.flowJSON) || hasJsonContent(data.attachments),
    { message: 'Either text, markdownText, flowJSON, or attachments is required', path: ['text'] },
  );

/** What postMessage / updateMessage / deleteMessage answer. */
export const appsChatActionResponseSchema = z.object({
  eventType: z.enum(['MESSAGE_POSTED', 'MESSAGE_UPDATED', 'MESSAGE_DELETED']),
  conversationId: z.string(),
  messageId: z.string(),
  channelId: z.string().optional(),
  ticketId: z.string().optional(),
});

/** deleteMessage's body: the message, and the channel it must be in. Ids only, nothing encrypted. */
export const appsChatDeleteMessageBodySchema = z
  .object({
    messageId: z.string().min(1, 'Message ID is required').trim(),
    channelId: z.string().min(1, 'Channel ID is required').trim().optional(),
    channelName: z.string().min(1, 'Channel name is required').trim().optional(),
  })
  .refine((data) => !!data.channelId || !!data.channelName, {
    message: 'Either channelId or channelName is required',
    path: ['channelId'],
  });

/**
 * agentProgress's body: an ephemeral "agent is working" signal (no DB write, Redis pub/sub
 * only), published by xyne-claw-auth while an agent runs. Not encrypted.
 */
export const appsChatAgentProgressBodySchema = z.object({
  conversationId: z.string().min(1).trim(),
  channelId: z.string().min(1).trim().optional(),
  agentSlug: z.string().min(1).trim().optional(),
  agentName: z.string().min(1).trim().optional(),
  toolLabel: z.string().optional(),
  status: z.enum(['working', 'done']).default('working'),
  /** The human who started the run: gates the Stop button. */
  triggeredByUserId: z.string().min(1).trim().optional(),
  /** The run id: scopes done-suppression so a straggler from a finished run can't resurrect the spinner. */
  sessionId: z.string().min(1).trim().optional(),
});

/** What agentProgress answers; `suppressed` when a late `working` from a finished run was dropped. */
export const appsChatAgentProgressResponseSchema = z.object({
  success: z.literal(true),
  suppressed: z.literal(true).optional(),
});

// ─── Reads of stored messages: their content and file names are sealed, opened as the answer
// goes out (the contract marks them unreadableString()).

const appsChatLimit = z.string().optional().transform((val) => (val ? parseInt(val, 10) : 1000));

const appsStoredAttachment = z.object({
  attachmentId: z.string(),
  fileName: unreadableString(),
  fileSize: z.number(),
  mimeType: z.string(),
  fileUrl: z.string(),
});
const dateish = z.union([z.date(), z.string()]);

/** channelHistory's query: the channel (channelId, else channelName, else conversationId), page by `cursor`. */
export const appsChatChannelHistoryQuerySchema = z
  .object({
    channelId: z.string().min(1, 'Channel ID is required').trim().optional(),
    channelName: z.string().min(1, 'Channel name is required').trim().optional(),
    conversationId: z.string().min(1, 'Conversation ID is required').trim().optional(),
    limit: appsChatLimit,
    cursor: z.string().optional(),
  })
  .refine((data) => !!data.channelId || !!data.channelName || !!data.conversationId, {
    message: 'Either channelId, channelName, or conversationId is required',
    path: ['channelId'],
  });

export const appsChatConversationRepliesQuerySchema = z.object({
  channelId: z.string().min(1, 'Channel ID is required').trim().optional(),
  channelName: z.string().min(1, 'Channel name is required').trim().optional(),
  conversationId: z.string().min(1, 'Conversation ID is required').trim(),
  limit: appsChatLimit,
  cursor: z.string().optional(),
});

/** `/apps/chat`: the native chat API for bots. Key order is the mount order. */
export const chat = route('/chat', {
  postMessage: {
    method: 'POST',
    path: '/postMessage',
    body: appsChatPostMessageBodySchema,
    // `text` is Slack format (built into HTML by compose; the facts come from the result) or, with
    // contentFormat markdown, the content itself: hence both sets of facts.
    sourceToDerived: {
      markdownText: { ...contentFacts, ...markdownFacts },
      text: { ...contentFacts, ...slackTextFacts },
      attachments: slackPartFacts,
      flow: flowFacts,
    },
    response: appsChatActionResponseSchema,
  },
  postEphemeral: {
    method: 'POST',
    path: '/postEphemeral',
    body: appsChatPostEphemeralBodySchema,
    // Never stored: nothing reads facts of markdownText; `text` is built into HTML as for postMessage.
    sourceToDerived: { markdownText: markdownFacts, text: slackTextFacts, attachments: slackPartFacts, flow: flowFacts },
    response: appsChatPostEphemeralResponseSchema,
  },
  updateMessage: {
    method: 'POST',
    path: '/updateMessage',
    body: appsChatUpdateMessageBodySchema,
    sourceToDerived: { markdownText: markdownFacts, text: slackTextFacts, attachments: slackPartFacts, flowJSON: flowFacts },
    response: appsChatActionResponseSchema,
  },
  deleteMessage: {
    method: 'POST',
    path: '/deleteMessage',
    body: appsChatDeleteMessageBodySchema,
    response: appsChatActionResponseSchema,
  },
  agentProgress: {
    method: 'POST',
    path: '/agentProgress',
    body: appsChatAgentProgressBodySchema,
    response: appsChatAgentProgressResponseSchema,
  },
  /** A channel's conversations (their first messages), newest first, a page at a time. */
  channelHistory: {
    method: 'GET',
    path: '/channelHistory',
    query: appsChatChannelHistoryQuerySchema,
    response: z.object({
      items: z.array(
        z.object({
          initialMessageId: z.string(),
          conversationId: z.string(),
          content: unreadableString(),
          /** The content, or "Sent an attachment" when it is blank. */
          cleanContent: unreadableString(),
          userId: z.string(),
          createdAt: dateish,
          ticketId: z.string().optional(),
          attachments: z.array(appsStoredAttachment).optional(),
        }),
      ),
      nextCursor: z.string().optional(),
      hasMore: z.boolean(),
      channelId: z.string(),
    }),
  },
  /** A conversation's messages, a page at a time. */
  conversationReplies: {
    method: 'GET',
    path: '/conversationReplies',
    query: appsChatConversationRepliesQuerySchema,
    response: z.object({
      items: z.array(
        z.object({
          messageId: z.string(),
          conversationId: z.string(),
          parentMessageId: z.string().nullable(),
          content: unreadableString(),
          cleanContent: unreadableString(),
          userId: z.string(),
          createdAt: dateish,
          ticketId: z.string().optional(),
          attachments: z.array(appsStoredAttachment).optional(),
        }),
      ),
      nextCursor: z.string().optional(),
      hasMore: z.boolean(),
      channelId: z.string(),
    }),
  },
  /** A conversation's attachments (their stored rows; `originalFilename` sealed). */
  conversationAttachments: {
    method: 'GET',
    path: '/conversationAttachments',
    query: z.object({ conversationId: z.string().min(1, 'Conversation ID is required').trim() }),
    response: z.object({
      conversationId: z.string(),
      attachments: z.array(z.looseObject({ id: z.string(), originalFilename: unreadableString() })),
    }),
  },
});
