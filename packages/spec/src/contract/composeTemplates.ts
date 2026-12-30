/**
 * Every compose template's declaration: its name (what the backend sends to the encryption service)
 * and its inputs (`unreadableString()` marks what the backend holds only encrypted). The build of each
 * one is in @xyne/transform (src/compose.ts, COMPOSE_BUILDERS), keyed by the same name.
 */
import { unreadableString } from '../core/unreadable-string.js';
import { z } from 'zod';
import { declareComposeTemplate } from '../core/compose.js';
import {
  vespaLabeledTextTemplate,
  brainGeneratedTemplate,
  vespaMessageHasLinksTemplate,
  vespaMessageLinksTemplate,
  vespaMessageTextTemplate,
  vespaPlainTextTemplate,
  vespaTextChunksTemplate,
  vespaTicketDescriptionCleanTemplate,
} from './indexingTemplates.js';

export const slackUserTargetSchema = z.union([
  z.object({ id: z.string(), name: z.string(), email: z.string().optional(), picture: z.string().optional() }),
  z.object({ unknownName: z.string() }),
]);

export const slackGroupTargetSchema = z.union([
  z.object({ id: z.string(), name: z.string(), alias: z.string().optional(), description: z.string().optional() }),
  z.object({ unknownName: z.string() }),
]);

export const slackChannelTargetSchema = z.union([
  z.object({ id: z.string(), name: z.string(), isPrivate: z.boolean() }),
  z.object({ unknownName: z.string() }),
]);

/** What the Slack ids a message mentions refer to, as the backend looked them up (SlackMentionTargets). */
export const slackMentionTargetsSchema = z.object({
  users: z.record(z.string(), slackUserTargetSchema),
  groups: z.record(z.string(), slackGroupTargetSchema),
  channels: z.record(z.string(), slackChannelTargetSchema),
});

export const customEmojiSchema = z.object({ name: z.string(), id: z.string() });

/** One part of a joinText value: plain text, or a sealed value with the steps applied to it. */
export const joinTextPartSchema = z.union([
  z.string(),
  z.object({
    sealed: unreadableString().nullable(),
    /**
     * Applied in order to the sealed value's text: trim, escapeHtml (for HTML output), stripHtml
     * (HTML to readable plain text), stripTags (only the tags removed, as `cleanContent` always was),
     * stripCitations (an agent's citation blocks and tokens), markdownToHtml,
     * stripReplyPrefix (an email subject's leading `Re:` / `Fwd:` / `Fw:`, repeated, any case; then trimmed).
     */
    steps: z.array(z.enum(['trim', 'escapeHtml', 'stripHtml', 'stripTags', 'stripReplyPrefix', 'stripCitations', 'markdownToHtml'])).optional(),
    /** Cut to this many characters after the steps. */
    maxLength: z.number().int().positive().optional(),
    /** Used when the sealed value is null or empty after the steps. */
    fallback: z.string().optional(),
  }),
]);

/** What is done to a sealed value's text before it is placed: in order, then cut to maxLength. */
export const textStepsSchema = z.array(z.enum(['trim', 'stripHtml'])).optional();

/** One part of a joined text value: plain text, or a sealed value with its steps. */
export const joinPartSchema = z.union([
  z.string(),
  z.object({ sealed: unreadableString().nullable(), steps: textStepsSchema, maxLength: z.number().int().positive().optional() }),
]);

/** Where a summary point's citation (a 1-based message number) points: the ids the backend holds. */
export const citationTargetSchema = z.object({
  messageId: z.string().optional(),
  conversationId: z.string().optional(),
  channelId: z.string().optional(),
  entityType: z.string().optional(),
  entityId: z.string().optional(),
  canvasId: z.string().optional(),
  callId: z.string().optional(),
  ticketId: z.string().optional(),
});

/** One part of a mail text: plain text, or a sealed value with the steps applied to it. */
export const mailTextPartSchema = z.union([
  z.string(),
  z.object({
    sealed: unreadableString().nullable(),
    /**
     * Applied in order: trim; escapeHtml (for HTML output); filenameStem (a file name's stem: the
     * characters files cannot hold become '-', spaces collapse, trailing dots go); stripReplyPrefix
     * (an email subject's leading `Re:` / `Fwd:` / `Fw:`, repeated, any case; then trimmed).
     */
    steps: z.array(z.enum(['trim', 'escapeHtml', 'filenameStem', 'stripReplyPrefix'])).optional(),
    /** Used when the sealed value is null or empty after the steps. */
    fallback: z.string().optional(),
  }),
]);

/** A mail text: its parts joined. */
export const mailTextSchema = z.array(mailTextPartSchema);

/**
 * A forwarded message's content (`ForwardedMessage` XML): built from the original message as the
 * server read it and the forwarder's optional text, so nothing in it comes from the client but
 * that text. Re-forwarding a forward forwards its optional text when it has one, else what it
 * forwarded (`buildForwardedMessageContent`).
 */
export const forwardedMessageTemplate = declareComposeTemplate({
  name: 'forwardedMessage',
  inputs: z.object({
    originalMessageId: z.string(),
    originalSenderId: z.string(),
    originalSenderName: z.string().nullable(),
    originalCreatedAt: z.number(),
    originalConversationId: z.string(),
    originalChannelId: z.string().nullable(),
    originalMsgType: z.string().nullable(),
    originalContent: unreadableString(),
    optionalText: unreadableString().nullable(),
  }),
});

/**
 * An edited forward's content: the stored forward with its optional text replaced, everything it
 * forwards (the original's text, sender, date, ids) kept as stored. The client sends only the new
 * text, so an edit cannot change what the forward quotes. Refused when the stored content is not
 * a forward.
 */
export const forwardedMessageEditTemplate = declareComposeTemplate({
  name: 'forwardedMessageEdit',
  inputs: z.object({
    storedContent: unreadableString(),
    optionalText: unreadableString().nullable(),
  }),
});

/** `conversations.initial_message_md`: the conversation's first message, as `buildInitialMessageMd` writes it. */
export const initialMessageMdTemplate = declareComposeTemplate({
  name: 'initialMessageMd',
  inputs: z.object({
    messageId: z.string().min(1),
    conversationId: z.string(),
    workspaceId: z.string().nullable().optional(),
    senderId: z.string(),
    content: unreadableString(),
    msgType: z.string(),
    createdAt: z.number(),
    hasAttachment: z.boolean().optional(),
    edited: z.boolean().optional(),
    isDeleted: z.boolean().optional(),
    showInChannel: z.boolean().optional(),
    visibleTo: z.string().nullable().optional(),
    metadata: z.unknown().optional(),
    nudgeCount: z.number().nullable().optional(),
    isSent: z.boolean().optional(),
    reactions_md: z.string().nullable().optional(),
    link_preview_md: unreadableString().nullable().optional(),
    childConversationId: z.string().nullable().optional(),
  }),
});

/** `conversations.parent_message_md`: the message a thread or sub-ticket hangs off, as `serializeParentMessageMd` writes it. */
export const parentMessageMdTemplate = declareComposeTemplate({
  name: 'parentMessageMd',
  inputs: z.object({
    messageId: z.string().min(1),
    conversationId: z.string().nullable().optional(),
    channelId: z.string().nullable().optional(),
    senderId: z.string(),
    content: unreadableString(),
    msgType: z.string(),
    createdAt: z.number(),
    anchorType: z.string().nullable().optional(),
  }),
});

/**
 * A bot's message content (HTML) from Slack-format input (`text` in mrkdwn, `attachments`,
 * `blocks`), built here so the encryption service can build it from `text` it holds encrypted:
 * `style` picks the API's own rules (`apps`: the native Xyne Apps chat API; `slack`: the
 * Slack-compatible API), then the content is trimmed and its custom emojis inlined, as
 * conversationService does for plaintext.
 *
 * Every lookup is the backend's, done first from plain ids: `mentions` (the Slack ids the
 * `slackMention*` facts found), `handles` and `idMaps` (slack style only; `{}` for apps), and
 * `emojis` (the `emojiShortcodes` facts). `screenId` is a flow card's id (given, so the build is
 * pure). `attachments` and `blocks` are plain for now (the ingress transit proxy encrypts
 * top-level strings only).
 */
export const botMessageContentTemplate = declareComposeTemplate({
  name: 'botMessageContent',
  inputs: z.object({
    style: z.enum(['apps', 'slack']),
    text: unreadableString().nullable(),
    /** Slack `attachments` / `blocks` as the bot sent them, sealed whole: JSON text. */
    attachments: unreadableString().nullable(),
    blocks: unreadableString().nullable(),
    mrkdwn: z.boolean().nullable(),
    handles: z.record(z.string(), z.string()),
    mentions: slackMentionTargetsSchema,
    idMaps: z.object({ users: z.record(z.string(), z.string()), groups: z.record(z.string(), z.string()) }),
    screenId: z.string(),
    /**
     * An ephemeral card's capability (slack chat.postEphemeral): the app and the signed token
     * deliverEphemeralMessage minted for it. The flow card then carries them as
     * deliverEphemeralMessage's own cards do (token in `data`, appId and flow id attributes),
     * so its actions work. Null elsewhere.
     */
    ephemeral: z.object({ appId: z.string(), token: z.string() }).nullable().optional(),
    emojis: z.array(customEmojiSchema),
  }),
});

/**
 * A Xyne Apps bot's v2 Flow UI card, sent sealed whole (JSON text), checked and built: the stored
 * message content (`<div data-flow-json=… data-flow-appid=… data-flow-id=…>fallback</div>`) or, with
 * `output: 'json'`, the flow itself (JSON text) for a popup. `complete` fills what an app may leave
 * out (screenId → `flowId`, components, loadingComponentIds); the card's `data-flow-id` is `flowId`,
 * or with `idFromScreen` the flow's screenId; `token` is an ephemeral card's capability, put in the
 * flow's `data`. An invalid flow fails (the `flowErrors` fact says why first).
 */
export const appFlowMessageTemplate = declareComposeTemplate({
  name: 'appFlowMessage',
  inputs: z.object({
    flow: unreadableString(),
    appId: z.string(),
    flowId: z.string(),
    complete: z.boolean(),
    idFromScreen: z.boolean(),
    token: z.string().nullable(),
    output: z.enum(['content', 'json']),
  }),
});

/**
 * A Xyne Apps message's content from markdown (`markdownText`, or `text` with contentFormat
 * markdown): the markdown, sanitized for storage (sanitizeMessageContent), then trimmed and its
 * custom emojis inlined, as conversationService does for plaintext; here so the encryption
 * service can build it from text it holds encrypted.
 */
export const markdownContentTemplate = declareComposeTemplate({
  name: 'markdownContent',
  inputs: z.object({ markdown: unreadableString(), emojis: z.array(customEmojiSchema) }),
});

/**
 * Text built from plain parts and sealed values, for values the backend builds but must not read:
 * a recording's file name from the call title, a canvas title ("Detailed Summary - <title>"), a
 * scheduled message's body, an activity line. Each sealed part can be trimmed, HTML-escaped, cut
 * and given a fallback; the result is encrypted again, so the text never comes back.
 */
export const joinTextTemplate = declareComposeTemplate({
  name: 'joinText',
  inputs: z.object({ parts: z.array(joinTextPartSchema), maxLength: z.number().int().positive().optional() }),
});

/** A ticket card (TicketCardSummary): its title and description sealed, the rest plain ticket data. */
const ticketCardInputs = z.object({
  id: z.string().min(1),
  title: unreadableString().nullable().optional(),
  description: unreadableString().nullable().optional(),
  statusV2: z.string().nullable().optional(),
  priority: z.string().nullable().optional(),
  assignedTo: z.string().nullable().optional(),
  createdBy: z.string().nullable().optional(),
  createdAt: z.number().nullable().optional(),
  eta: z.number().nullable().optional(),
  xyneId: z.string().nullable().optional(),
  stageName: z.string().nullable().optional(),
  ticketType: z.string().nullable().optional(),
  channelId: z.string().nullable().optional(),
  conversationId: z.string().nullable().optional(),
});

/**
 * `conversations.ticket_md`: the ticket card snapshot (serializeTicketMd), sealed because it
 * carries the ticket's title and description.
 */
export const ticketMdTemplate = declareComposeTemplate({
  name: 'ticketMd',
  inputs: ticketCardInputs,
});

/**
 * `conversations.sub_tickets_md`: the parent ticket's child cards (serializeSubTicketsMd), sealed
 * because each card carries its ticket's title. `total` is how many children there are (> 0).
 */
export const subTicketsMdTemplate = declareComposeTemplate({
  name: 'subTicketsMd',
  inputs: z.object({ total: z.number().int().positive(), items: z.array(ticketCardInputs) }),
});

/**
 * A Google Calendar event's description with the managed "Join Xyne Call" block upserted
 * (calendarConferencePatcher): the description is sealed, the room link is plain.
 */
export const calendarManagedDescriptionTemplate = declareComposeTemplate({
  name: 'calendarManagedDescription',
  inputs: z.object({ description: unreadableString().nullable(), roomLink: z.string().min(1) }),
});

/**
 * A call's sealed transcript document (`{ entries, formatted, numbered, stats }`, as the
 * transcription agent seals it) from its entries, speaker and text sealed (Google Meet's
 * transcript, read through the egress gateway). Composed with `container` (compose-batch): the
 * document is sealed into the call's transcript object, under the call's transcript key.
 */
export const sealedTranscriptDocumentTemplate = declareComposeTemplate({
  name: 'sealedTranscriptDocument',
  inputs: z.object({
    entries: z.array(
      z.object({
        user: unreadableString().nullable(),
        text: unreadableString(),
        timestamp: z.number(),
        participant_identity: z.string(),
      }),
    ),
  }),
});

/**
 * A web page's link preview, from its HTML (sealed: fetched through the egress gateway):
 * `field` absent, the stored `link_preview_md` block (Message.link_preview_md); else that one
 * field, for the link-preview API.
 */
export const linkPreviewTemplate = declareComposeTemplate({
  name: 'linkPreview',
  inputs: z.object({
    html: unreadableString(),
    url: z.string().min(1),
    field: z.enum(['title', 'description', 'siteName', 'image', 'favicon']).optional(),
  }),
});

/** The text under one key of a sealed JSON object of texts; '' when the key is absent. */
export const jsonTextTemplate = declareComposeTemplate({
  name: 'jsonText',
  // `any`: a number, boolean or list comes as its JSON text, and text that is not JSON gives ''.
  inputs: z.object({ json: unreadableString(), key: z.string(), any: z.boolean().optional() }),
});

/**
 * A slash-command artifact message's content with the summary of its finished call baked into
 * its FlowJSON (withSlashCommandArtifactEndedCall); the content unchanged when it is not an
 * artifact card.
 */
export const slashArtifactEndedCallTemplate = declareComposeTemplate({
  name: 'slashArtifactEndedCall',
  inputs: z.object({ content: unreadableString(), endedCall: z.record(z.string(), z.unknown()) }),
});

/** `message_artifacts.messagePreview`: the artifact card's body text (getSlashCommandArtifactProjection); '' when none. */
export const slashArtifactPreviewTemplate = declareComposeTemplate({
  name: 'slashArtifactPreview',
  inputs: z.object({ content: unreadableString() }),
});

/**
 * `messages.link_preview_md` for a link to another message (serializeMessagePreviewMd): the linked
 * message's sealed content (cut to `contentMaxLength`), its attachments' sealed names (in the order
 * of `preview.attachments`), its ticket's sealed title and description and its own link preview (nested).
 * `preview` carries every other, plain field of MessagePreviewData.
 */
export const messagePreviewMdTemplate = declareComposeTemplate({
  name: 'messagePreviewMd',
  inputs: z.object({
    preview: z.record(z.string(), z.unknown()),
    content: unreadableString(),
    contentMaxLength: z.number().int().positive().optional(),
    attachmentNames: z.array(unreadableString()).optional(),
    ticketTitle: unreadableString().nullable().optional(),
    ticketDescription: unreadableString().nullable().optional(),
    nestedLinkPreviewMd: unreadableString().nullable().optional(),
  }),
});

export const unreadableJsonTemplate = declareComposeTemplate({
  name: 'sealedJson',
  inputs: z.object({
    skeleton: z.unknown(),
    sealed: z.array(
      z.object({
        path: z.array(z.union([z.string(), z.number().int().nonnegative()])).min(1),
        value: unreadableString().nullable().optional(),
        parts: z.array(joinPartSchema).optional(),
        steps: textStepsSchema,
        maxLength: z.number().int().positive().optional(),
      }),
    ),
    indent: z.number().int().min(0).max(8).optional(),
  }),
});

/**
 * The summariser's user message (formatSummaryPrompt): the numbered messages with their HTML
 * stripped. A message's text is sealed (`content`) or plain (`plainContent`: an email, built
 * from unsealed fields).
 */
export const summaryPromptTemplate = declareComposeTemplate({
  name: 'summaryPrompt',
  inputs: z.object({
    summarizationType: z.enum(['thread', 'channel', 'searchMessage', 'recap', 'emailThread']),
    searchQuery: z.string().optional(),
    messages: z.array(
      z.object({
        authorName: z.string(),
        createdAtMs: z.number(),
        hasAttachment: z.boolean().optional(),
        content: unreadableString().nullable().optional(),
        plainContent: z.string().optional(),
      }),
    ),
  }),
});

/**
 * The email priority prompt with the email filled in (fillPriorityPrompt): the desk's sealed
 * prompt with its {subject}/{body} placeholders replaced, or the default prompt when it has no text.
 */
export const priorityPromptTemplate = declareComposeTemplate({
  name: 'priorityPrompt',
  inputs: z.object({
    customPrompt: unreadableString().nullable(),
    defaultPrompt: z.string(),
    /** The email: `emails.subject` / `emails.body` (sealed), or a sample email's plain text (the preview). */
    subject: z.string().optional(),
    body: z.string().optional(),
    unreadableSubject: unreadableString().optional(),
    unreadableBody: unreadableString().optional(),
  }),
});

/**
 * A message's text as the proactivity policy reads it (services/proactivity/policy.ts): HTML to
 * plain text, then `clip` cuts it to `max` characters with an ellipsis, and `clean` also
 * collapses runs of quote marks and turns backticks into quotes (they point into XOR's state).
 */
export const proactivityTextTemplate = declareComposeTemplate({
  name: 'proactivityText',
  inputs: z.object({
    content: unreadableString(),
    form: z.enum(['clip', 'clean']),
    max: z.number().int().positive(),
  }),
});

/**
 * A Radar thread card's headline from the conversation's initial_message_md: a forwarded
 * `:::initialMessage` snapshot is unwrapped to its content, rich-editor HTML becomes one line of
 * text, cut to 200 characters. HTML to text is stripHtmlText here (the backend used html-to-text,
 * which shared does not have): links keep their label, images and custom emoji drop out.
 */
export const radarThreadPreviewTemplate = declareComposeTemplate({
  name: 'radarThreadPreview',
  inputs: z.object({ md: unreadableString() }),
});

/**
 * A decision question quoting a candidate whose text holds sealed values (related context,
 * ticket duplicates): a chat thread's first `messages` (HTML stripped, empty ones dropped,
 * "Opening message:" / "Reply n:"), or else `lines` (each sealed part HTML stripped and, with
 * its own maxLength, cut with "..."; empty lines dropped). The text is clipped with "…" at
 * `maxChars` when given, fenced under `header` with runs of quote marks and backticks taken
 * out, then the question.
 */
export const quotedCandidateQuestionTemplate = declareComposeTemplate({
  name: 'quotedCandidateQuestion',
  inputs: z.object({
    header: z.string(),
    question: z.string(),
    maxChars: z.number().int().positive().optional(),
    messages: z.array(unreadableString()).optional(),
    lines: z.array(
      z.array(
        z.union([
          z.string(),
          z.object({ sealed: unreadableString(), maxLength: z.number().int().positive().optional() }),
        ]),
      ),
    ),
  }),
});

/**
 * A sealed value made ready for a prompt (call AI): trimmed, control characters other than
 * newlines and tabs removed, cut to `maxLength` (with an ellipsis when `ellipsis`).
 */
export const promptTextTemplate = declareComposeTemplate({
  name: 'promptText',
  inputs: z.object({
    text: unreadableString(),
    trim: z.boolean().optional(),
    stripControl: z.boolean().optional(),
    maxLength: z.number().int().positive().optional(),
    ellipsis: z.boolean().optional(),
  }),
});

export const recapSummaryTemplate = declareComposeTemplate({
  name: 'recapSummary',
  inputs: z.object({
    reply: unreadableString(),
    targets: z.record(z.string(), citationTargetSchema),
    messageCount: z.number().int().nonnegative(),
  }),
});

/**
 * A summary to show (thread, channel, email thread, search results): the summariser's output
 * as the summarize stream sent it, `{ summary, keyPoints, participantCount, messageCount }`,
 * each key point's citation resolved from the message ids and entities the backend numbered.
 */
export const summaryOutputTemplate = declareComposeTemplate({
  name: 'summaryOutput',
  inputs: z.object({
    reply: unreadableString(),
    /** Message number → message id. */
    messageIds: z.record(z.string(), z.string()),
    /** Message number → the entity it stands for (messages, canvases, calls, tickets). */
    entities: z.record(z.string(), citationTargetSchema),
    messageCount: z.number().int().nonnegative(),
    participantCount: z.number().int().nonnegative(),
  }),
});

/**
 * A message shortcut's `context.flowJSON` for the app: the message's FlowJSON as JSON text, or ''
 * when the message is not a flow message (or its FlowJSON does not parse).
 */
export const appShortcutFlowJsonTemplate = declareComposeTemplate({
  name: 'appShortcutFlowJson',
  inputs: z.object({ content: unreadableString() }),
});

/** A message shortcut's `values.text` for the app: the message text with mentions as `<userid:…>` / `<groupid:…>`. */
export const appShortcutTextTemplate = declareComposeTemplate({
  name: 'appShortcutText',
  inputs: z.object({ content: unreadableString() }),
});

/** A bot message's content with a ticket suggestion moved to `created` in its frontmatter. */
export const ticketSuggestionCreatedTemplate = declareComposeTemplate({
  name: 'ticketSuggestionCreated',
  inputs: z.object({
    content: unreadableString(),
    suggestionId: z.string(),
    ticket: z.object({
      ticketId: z.string(),
      xyneId: z.string(),
      title: z.string(),
      conversationId: z.string(),
      createdBy: z.string(),
      createdAt: z.string(),
    }),
  }),
});

/** A Pulse actionables message's content with item `itemId` moved to `pulseSent`. */
export const pulseItemSentTemplate = declareComposeTemplate({
  name: 'pulseItemSent',
  inputs: z.object({ content: unreadableString(), itemId: z.string(), sentAt: z.string() }),
});

/** A Pulse actionables message's content with merchant `localMerchantId` updated. */
export const pulseMerchantTemplate = declareComposeTemplate({
  name: 'pulseMerchant',
  inputs: z.object({
    content: unreadableString(),
    localMerchantId: z.string(),
    update: z.object({
      name: z.string(),
      orgId: z.string(),
      merchantId: z.string().nullable(),
      productId: z.string().nullable(),
    }),
  }),
});

/** A bot message's content with its app actions moved to `actioned` after action `actionId` was clicked. */
export const appActionActionedTemplate = declareComposeTemplate({
  name: 'appActionActioned',
  inputs: z.object({ content: unreadableString(), actionId: z.string(), actionedAt: z.string() }),
});

/**
 * A channel message that @mentions a bot, without the bot's own mention span: the question the
 * bot is asked (the caller then turns the HTML into text with joinText's `stripHtml`).
 */
export const botMentionQuestionHtmlTemplate = declareComposeTemplate({
  name: 'botMentionQuestionHtml',
  inputs: z.object({ content: unreadableString(), botUserId: z.string() }),
});

/**
 * A message as its notification shows it: the text cut short, a forward by its note and
 * original, a flow card by its label. Not stored: the result goes into the notification event and
 * is encrypted for each recipient's client as it is delivered.
 */
export const notificationPreviewTemplate = declareComposeTemplate({
  name: 'notificationPreview',
  inputs: z.object({ content: unreadableString(), msgType: z.string(), hasAttachment: z.boolean() }),
});

/**
 * Which of each user's notification keywords a message contains, as JSON
 * `{ <userId>: [<keyword>] }` with users that match nothing left out. Read by the backend as it
 * is (services/encryption/unreadableBuilder.ts, matchKeywordsSafe), never stored.
 */
export const keywordMatchesTemplate = declareComposeTemplate({
  name: 'keywordMatches',
  inputs: z.object({ content: unreadableString(), keywordsByUser: z.record(z.string(), z.array(z.string())) }),
});

/**
 * A desk reply's HTML (`body` plain, or `unreadableBody` when an automation's template uses an email's text) with the previous mail (`quoted`, `emails.body`) quoted under
 * it, Gmail style, attributed to `from` on `dateLabel`. The body as it is when `quoted` is empty or
 * the body already holds a quote (utils/replyQuote.ts did this on the plaintext). Stored as the
 * reply's `emails.body` and sent.
 */
export const replyQuoteTemplate = declareComposeTemplate({
  name: 'replyQuote',
  inputs: z.object({
    body: z.string().optional(),
    unreadableBody: unreadableString().optional(),
    quoted: unreadableString().nullable(),
    from: z.string(),
    dateLabel: z.string(),
  }),
});

/**
 * A telephony call email's `emails.body` (JSON): `payload`, the plain call state the backend built,
 * with the keys in `keep` taken from the stored body (`previous`) when `payload` has none:
 * `disposition`, `comments`, the whole `transcription`, or `transcriptionSummary` (the stored AI
 * summary under the transcription `payload` sets). Read back through the `callState` fact.
 */
export const telephonyCallBodyTemplate = declareComposeTemplate({
  name: 'telephonyCallBody',
  inputs: z.object({
    previous: unreadableString().nullable(),
    payload: z.record(z.string(), z.unknown()),
    keep: z.array(z.enum(['disposition', 'comments', 'transcription', 'transcriptionSummary'])),
  }),
});

/**
 * A ticket's email thread as tag generation's LLM reads it (tags/deskEmail.ts): the first mail's
 * subject, then each email's label, sender, date and own new text (quotes, attributions and
 * disclaimers removed). A prompt part, never stored.
 */
export const deskEmailTagContextTemplate = declareComposeTemplate({
  name: 'deskEmailTagContext',
  inputs: z.object({
    subject: unreadableString(),
    emails: z.array(z.object({ label: z.string(), from: z.string(), date: z.string(), body: unreadableString() })),
  }),
});

/**
 * `tickets.description` from the description generator's reply (`{"description": "…"}`, sealed):
 * the description trimmed and cut to `maxLength` (with `...`); '' when the reply holds none.
 */
export const ticketDescriptionReplyTemplate = declareComposeTemplate({
  name: 'ticketDescriptionReply',
  inputs: z.object({ reply: unreadableString(), maxLength: z.number().int().positive() }),
});

/** The AI summary stored in a telephony call email's body ('' when none): the summarize answer. */
export const telephonyCallSummaryTemplate = declareComposeTemplate({
  name: 'telephonyCallSummary',
  inputs: z.object({ body: unreadableString() }),
});

/** How `textContains` matches a needle against the text. */
export const TEXT_MATCH_MODES = ['contains', 'equals', 'startsWith', 'endsWith', 'gt', 'gte', 'lt', 'lte'] as const;
export type TextMatchMode = (typeof TEXT_MATCH_MODES)[number];

/**
 * Which of `needles` a sealed text contains (automation filters on an email's subject or body:
 * substring, case-insensitive unless `caseSensitive`), as a JSON list of the needles found, in
 * their order. Read by the backend as it is (services/encryption/unreadableBuilder.ts, matchTextSafe),
 * never stored.
 */
export const textContainsTemplate = declareComposeTemplate({
  name: 'textContains',
  inputs: z.object({
    text: unreadableString(),
    needles: z.array(z.string()),
    caseSensitive: z.boolean(),
    /**
     * How a needle matches: anywhere (filters, `contains` conditions), the whole text, its start or
     * its end; or, for a text that is a number, greater or less than the needle read as a number
     * (never when either is not a number).
     */
    mode: z.enum(TEXT_MATCH_MODES).optional(),
  }),
});

/**
 * A sealed message's content as conversationService stores it (delayed, draft and scheduled
 * messages delivered by the server): trimmed, then custom emoji shortcodes as inline images
 * (`emojis`, looked up by the backend for the `emojiShortcodes` facts); a flow card only trimmed.
 */
export const storedMessageContentTemplate = declareComposeTemplate({
  name: 'storedMessageContent',
  inputs: z.object({ content: unreadableString(), emojis: z.array(z.object({ name: z.string(), id: z.string() })) }),
});

/**
 * An external bot's streamed (SSE) reply as the message it posts, read as the bot runtime's
 * default SSE parser reads it: blank-line separated messages; each `data:` that is JSON adds its
 * `content` string, any other `data:` (except `[DONE]`) adds itself.
 */
export const botStreamTextTemplate = declareComposeTemplate({
  name: 'botStreamText',
  inputs: z.object({ reply: unreadableString() }),
});

/**
 * One sealed field of a JSON mail request (Graph): a subject, a body, an attachment's name, or an
 * attachment's `contentBytes` (`encoding: 'base64'`, the text's UTF-8 bytes).
 */
export const mailTextTemplate = declareComposeTemplate({
  name: 'mailText',
  inputs: z.object({ parts: mailTextSchema, encoding: z.enum(['text', 'base64']).optional() }),
});

/** A call invite / change mail's HTML (renderCallInvitationHtml) with a sealed title or body lines. */
export const callInvitationHtmlTemplate = declareComposeTemplate({
  name: 'callInvitationHtml',
  inputs: z.object({
    title: mailTextSchema,
    startsAt: z.number(),
    endsAt: z.number(),
    timezone: z.string(),
    organizerName: z.string(),
    organizerEmail: z.string(),
    orgName: z.string().optional(),
    joinUrl: z.string(),
    /** Already sanitised HTML, or lines built with escapeHtml steps. */
    userBodyHtml: mailTextSchema,
    heading: z.string().optional(),
    hideJoin: z.boolean().optional(),
  }),
});

/** A call invite's `invite.ics` (buildCallInvitationIcs) with a sealed title. */
export const callInvitationIcsTemplate = declareComposeTemplate({
  name: 'callInvitationIcs',
  inputs: z.object({
    uid: z.string(),
    title: mailTextSchema,
    startsAt: z.number(),
    endsAt: z.number(),
    stampedAt: z.number(),
    organizerName: z.string(),
    organizerEmail: z.string(),
    attendeeEmails: z.array(z.string()),
    joinUrl: z.string(),
  }),
});

/**
 * A whole mail message as Gmail's `raw` (base64url of the RFC 5322 text, buildMailMime), so the
 * request body is `{ raw: <this> }`: one sealed value the egress gateway opens whole. Binary
 * attachments travel as plain base64 inputs; text attachments (an invite's ICS) as mail text.
 */
export const mailMimeTemplate = declareComposeTemplate({
  name: 'mailMime',
  inputs: z.object({
    from: z.string(),
    to: z.array(z.string()),
    cc: z.array(z.string()).optional(),
    replyTo: z.string().optional(),
    inReplyTo: z.string().optional(),
    references: z.string().optional(),
    subject: mailTextSchema,
    html: mailTextSchema,
    text: mailTextSchema.optional(),
    attachments: z
      .array(
        z.object({
          name: mailTextSchema,
          contentType: z.string(),
          cid: z.string().optional(),
          content: z.union([z.object({ base64: z.string() }), z.object({ text: mailTextSchema })]),
        }),
      )
      .optional(),
    boundaryKey: z.string(),
    messageId: z.string(),
    date: z.number(),
  }),
});

/**
 * Imported Slack HTML (Message.content, Conversation.initial_message_md) with its
 * `<span>@unknown group</span>` mentions replaced by the resolved groups' spans
 * (replaceUnknownGroupMentions). `groups` are the resolved groups in order of first appearance in
 * the original Slack text, each with its mention count there.
 */
export const unknownGroupMentionsTemplate = declareComposeTemplate({
  name: 'unknownGroupMentions',
  inputs: z.object({
    html: unreadableString(),
    groups: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        alias: z.string().nullable().optional(),
        description: z.string().nullable().optional(),
        count: z.number().int().nonnegative(),
      }),
    ),
  }),
});

/**
 * Whether stored HTML still holds an "@unknown group" mention, asked without reading it: the text
 * with that marker removed. Composed with `current` set to the same stored value, the result is
 * `unchanged` exactly when the marker is absent. The value itself is never stored. The marker is
 * fixed here (not an input) so the template answers only this one question.
 */
export const unknownGroupProbeTemplate = declareComposeTemplate({
  name: 'unknownGroupProbe',
  inputs: z.object({ html: unreadableString() }),
});

/**
 * Canvas templates: the encryption service's compose canvas mode (`entityType: WORKSPACE_CANVAS`) builds only these,
 * each from one input shape. `doc` is a y-sweet doc, base64 Yjs v1. `update` is a Yjs v1 change to `doc`, base64, which the encryption service encrypts. The transformer never
 * reads y-sweet: a change is built on the `doc` it is given.
 */

/** The live doc, decrypted by the encryption service → `{ blocks, markdown }`: a head or a version. */
export const canvasSealedYsweetDocTemplate = declareComposeTemplate({
  name: 'canvasSealedYsweetDoc',
  inputs: z.object({ doc: z.string() }),
});

/** `blocks` → `{ blocks, markdown }`; with the current `doc` also the `update` that replaces its body (a server write). */
export const canvasPlainBlockNoteTemplate = declareComposeTemplate({
  name: 'canvasPlainBlockNote',
  inputs: z.object({ blocks: z.array(z.unknown()), doc: z.string().optional() }),
});

/**
 * An SDK write of a keyed canvas: the encryption service sets `markdown` and `blocks` from the sealed content.
 * → `{ markdown, update }`, the update replacing `doc`'s body.
 */
export const canvasSealedMarkdownTemplate = declareComposeTemplate({
  name: 'canvasSealedMarkdown',
  // `blocks`: the sealed blob's blocks, when it has them; markdown alone is lossy.
  inputs: z.object({ markdown: z.string(), doc: z.string(), blocks: z.array(z.unknown()).optional() }),
});

/**
 * An edit in markdown (Claw's) of a keyed canvas: the encryption service decrypts `markdown` and the live `doc`.
 * → `{ blocks, markdown, update }`, the update replacing `doc`'s body. Blocks markdown can't hold (a whiteboard's
 * drawing, a diagram) are kept from `doc`.
 */
export const canvasMarkdownEditTemplate = declareComposeTemplate({
  name: 'canvasMarkdownEdit',
  inputs: z.object({ markdown: unreadableString(), doc: z.string() }),
});

/**
 * M1's plain snapshot `doc` → `{ blocks, markdown, update }`: the update copies its body (or puts `blocks` in its
 * place) as fresh items and deletes every older item.
 */
export const canvasPlainYsweetDocTemplate = declareComposeTemplate({
  name: 'canvasPlainYsweetDoc',
  inputs: z.object({ doc: z.string(), blocks: z.array(z.unknown()).optional() }),
});

/**
 * The detailed-summary canvas from a call summary's LLM reply: the encryption service sets `reply` (the egress
 * proxy's LLM answer, decrypted there), the backend sends the rest. Returns `CallSummaryOutput` as JSON, with `doc`
 * also an `update` replacing its body; the encryption service seals `markdown` as the canvas blob.
 */
export const canvasSealedCallSummaryTemplate = declareComposeTemplate({
  name: 'canvasSealedCallSummary',
  inputs: z.object({
    reply: z.string(),
    doc: z.string().optional(),
    callId: z.string(),
    segments: z.array(z.object({ n: z.number(), timestamp: z.string(), speaker: z.string(), speakerId: z.string(), snippet: z.string() })),
    participants: z.array(z.object({ userId: z.string(), username: z.string(), userEmail: z.string(), userPicture: z.string() })),
  }),
});

/**
 * One text field of a model's JSON reply (its outermost JSON object), picked by `path`, e.g.
 * `['tags', 2, 'reason']`: '' when the path is missing or not text. For a reply the backend holds
 * sealed (chatCompletionUnreadable) and stores a part of, without reading it. `trim` trims it; a text
 * longer than `maxLength` is cut to `maxLength` characters, its last three '...'.
 */
export const replyJsonTextTemplate = declareComposeTemplate({
  name: 'replyJsonText',
  inputs: z.object({
    reply: unreadableString(),
    path: z.array(z.union([z.string(), z.number().int().nonnegative()])).min(1).max(8),
    trim: z.boolean().optional(),
    maxLength: z.number().int().min(4).optional(),
  }),
});

/** An email subject's ticket title: the subject without reply / forward prefixes, else the subject. */
export const emailTicketTitleTemplate = declareComposeTemplate({
  name: 'emailTicketTitle',
  inputs: z.object({ subject: unreadableString() }),
});

/**
 * One text of a desk mailbox's Gmail message (users.messages.get, format `full`, as JSON), for the
 * sealed columns it goes to: `subject` (emails.subject), `ticketTitle` (the subject without reply /
 * forward prefixes, else the subject), `body` (the cleaned HTML, else the text with `<br>`), `senderName`
 * (the From display name, else its address, else 'Unknown'), `attachmentName` (the `index`th
 * attachment's file name, as fact `gmailMessage` lists them). '' when the part is missing.
 */
export const gmailMessageTextTemplate = declareComposeTemplate({
  name: 'gmailMessageText',
  inputs: z.object({
    message: unreadableString(),
    part: z.enum(['subject', 'ticketTitle', 'body', 'senderName', 'attachmentName', 'attachmentData']),
    index: z.number().int().nonnegative().optional(),
  }),
});

/**
 * A workflow step's text as its author wrote it, with the run's values put in: `template` is the
 * author's text (sealed in the workflow definition, so the workflow worker never reads it) and
 * `values` the run's value for each `{{name}}` in it, sealed or plain, as the engine resolved them
 * (a list, not a record: the unreadable-input check follows arrays and objects). A name with no
 * value becomes empty text; when a name is listed twice, the first wins. The result is sealed, like
 * every compose result.
 */
export const workflowTextTemplate = declareComposeTemplate({
  name: 'workflowText',
  inputs: z.object({
    template: unreadableString(),
    values: z.array(z.object({ name: z.string().min(1), value: z.union([unreadableString(), z.string(), z.null()]) })),
  }),
});

/** Around a value's name inside `workflowExpression`'s `input`: private-use characters no text holds. */
export const WORKFLOW_EXPRESSION_VALUE_MARKS = { open: '\uE000', close: '\uE001' } as const;

/**
 * A workflow `{% expression %}` (JSONata) that reads sealed values of the run, evaluated where
 * they can be read. `expression` is the author's source, plain like the rest of the workflow
 * definition. `input` is the data it reads as JSON text, with each sealed value replaced by its
 * name between WORKFLOW_EXPRESSION_VALUE_MARKS; `values` holds those values by name (a list: the
 * unreadable-input check follows arrays and objects). The transformer puts the values back,
 * evaluates under the workflow engine's rules (time, depth and list limits, no patterns, no
 * `$eval`) and answers `{"text": ...}` (a text result as it is, a list or an object as JSON, none
 * as empty text) or `{"plain": ...}` for a number or true/false.
 *
 * The one template whose result is not always sealed: the encryption service seals the text,
 * and hands a number or true/false back readable as well (ComposeResult `plain`), so a run can
 * count, compare and branch on it. That tells the caller as much as a condition on sealed text
 * does (a yes/no), or a number computed from it; text is never handed back readable.
 */
export const workflowExpressionTemplate = declareComposeTemplate({
  name: 'workflowExpression',
  inputs: z.object({
    expression: z.string().min(1).max(10_000),
    input: z.string().max(2_000_000),
    values: z.array(z.object({ name: z.string().min(1), value: unreadableString() })).max(5_000),
  }),
});

/**
 * A sealed JSON object with the backend's own keys set over it (`{ ...json, ...patch }`): LiveKit room
 * metadata updated without the backend reading it. A `json` that is null, not JSON or not an object
 * counts as `{}` (as parseRoomMetadata did).
 */
export const jsonMergeTemplate = declareComposeTemplate({
  name: 'jsonMerge',
  inputs: z.object({ json: unreadableString().nullable(), patch: z.record(z.string(), z.json()) }),
});

/**
 * LiveKit work that needs a token of ours: a server API call, a person's token for
 * one room, or the call agent's to register as a worker. `canPublishSources` as LiveKit names them;
 * absent: all, empty: none.
 */
export const livekitTokenOperationSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('api'), service: z.string(), method: z.string(), timeoutSecs: z.number().optional() }),
  z.strictObject({
    type: z.literal('join-token'),
    room: z.string(),
    identity: z.string(),
    name: z.string().optional(),
    metadata: z.string().optional(),
    ttlSecs: z.number(),
    canPublishSources: z.array(z.string()).optional(),
  }),
  z.strictObject({ type: z.literal('agent-token') }),
]);

export type LivekitTokenOperation = z.output<typeof livekitTokenOperationSchema>;

/** Our LiveKit API key pair, plain, and the time in seconds: a build reads no clock. */
const livekitKeyPairSchema = z.object({ apiKey: z.string().min(1), apiSecret: z.string().min(1), now: z.number().int() });

export type LivekitKeyPair = z.output<typeof livekitKeyPairSchema>;

/**
 * A signed LiveKit token, as JSON `{ token, path? }` (@xyne/transform livekitToken, which decides what it
 * may allow). Asked for by the encryption service itself (seal-event, target livekit), which alone opens
 * the pair. `body`: an `api` operation's request JSON; `path`: where that call goes.
 */
export const livekitTokenTemplate = declareComposeTemplate({
  name: 'livekitToken',
  inputs: livekitKeyPairSchema.extend({ operation: livekitTokenOperationSchema, body: z.string().optional() }),
});

/** Whether LiveKit signed a webhook's token, as JSON `{ signedBodySha256 }`: the body hash in it, or null. Asked for as livekitToken is. */
export const livekitWebhookTemplate = declareComposeTemplate({
  name: 'livekitWebhook',
  inputs: livekitKeyPairSchema.extend({ token: z.string() }),
});

/**
 * The HMAC-SHA256 of a message under a sealed key, as lowercase hex: how a webhook's signature is
 * checked without its signing secret being read (a workflow trigger's `secret` credential).
 * `messageBase64` is the exact bytes received, base64. The result is sealed, like every compose
 * result; the caller compares it with the signature the sender gave (text match, equals).
 */
export const hmacSha256HexTemplate = declareComposeTemplate({
  name: 'hmacSha256Hex',
  inputs: z.object({ key: unreadableString(), messageBase64: z.string() }),
});

/**
 * A desk reply's editor HTML as Slack mrkdwn (utils/slack/htmlToMrkdwn.ts), sent as the message's
 * `text` through the egress gateway, never stored. Empty when the HTML holds no text.
 */
export const slackMrkdwnTemplate = declareComposeTemplate({
  name: 'slackMrkdwn',
  inputs: z.object({ html: unreadableString() }),
});

/** Every compose template, by name: the names the encryption service and the transformer accept. */
export const COMPOSE_TEMPLATES = {
  linkPreview: linkPreviewTemplate,
  sealedTranscriptDocument: sealedTranscriptDocumentTemplate,
  calendarManagedDescription: calendarManagedDescriptionTemplate,
  canvasSealedYsweetDoc: canvasSealedYsweetDocTemplate,
  canvasPlainBlockNote: canvasPlainBlockNoteTemplate,
  canvasSealedMarkdown: canvasSealedMarkdownTemplate,
  canvasMarkdownEdit: canvasMarkdownEditTemplate,
  canvasPlainYsweetDoc: canvasPlainYsweetDocTemplate,
  canvasSealedCallSummary: canvasSealedCallSummaryTemplate,
  forwardedMessage: forwardedMessageTemplate,
  forwardedMessageEdit: forwardedMessageEditTemplate,
  initialMessageMd: initialMessageMdTemplate,
  parentMessageMd: parentMessageMdTemplate,
  botMessageContent: botMessageContentTemplate,
  appFlowMessage: appFlowMessageTemplate,
  markdownContent: markdownContentTemplate,
  joinText: joinTextTemplate,
  ticketMd: ticketMdTemplate,
  subTicketsMd: subTicketsMdTemplate,
  jsonText: jsonTextTemplate,
  slashArtifactEndedCall: slashArtifactEndedCallTemplate,
  slashArtifactPreview: slashArtifactPreviewTemplate,
  messagePreviewMd: messagePreviewMdTemplate,
  storedMessageContent: storedMessageContentTemplate,
  appShortcutFlowJson: appShortcutFlowJsonTemplate,
  appShortcutText: appShortcutTextTemplate,
  ticketSuggestionCreated: ticketSuggestionCreatedTemplate,
  pulseItemSent: pulseItemSentTemplate,
  pulseMerchant: pulseMerchantTemplate,
  appActionActioned: appActionActionedTemplate,
  botMentionQuestionHtml: botMentionQuestionHtmlTemplate,
  notificationPreview: notificationPreviewTemplate,
  keywordMatches: keywordMatchesTemplate,
  textContains: textContainsTemplate,
  replyQuote: replyQuoteTemplate,
  slackMrkdwn: slackMrkdwnTemplate,
  telephonyCallBody: telephonyCallBodyTemplate,
  telephonyCallSummary: telephonyCallSummaryTemplate,
  deskEmailTagContext: deskEmailTagContextTemplate,
  ticketDescriptionReply: ticketDescriptionReplyTemplate,
  botStreamText: botStreamTextTemplate,
  quotedCandidateQuestion: quotedCandidateQuestionTemplate,
  radarThreadPreview: radarThreadPreviewTemplate,
  sealedJson: unreadableJsonTemplate,
  summaryPrompt: summaryPromptTemplate,
  priorityPrompt: priorityPromptTemplate,
  proactivityText: proactivityTextTemplate,
  promptText: promptTextTemplate,
  recapSummary: recapSummaryTemplate,
  replyJsonText: replyJsonTextTemplate,
  summaryOutput: summaryOutputTemplate,
  unknownGroupMentions: unknownGroupMentionsTemplate,
  unknownGroupProbe: unknownGroupProbeTemplate,
  mailText: mailTextTemplate,
  callInvitationHtml: callInvitationHtmlTemplate,
  callInvitationIcs: callInvitationIcsTemplate,
  mailMime: mailMimeTemplate,
  emailTicketTitle: emailTicketTitleTemplate,
  gmailMessageText: gmailMessageTextTemplate,
  jsonMerge: jsonMergeTemplate,
  livekitToken: livekitTokenTemplate,
  livekitWebhook: livekitWebhookTemplate,
  // the indexing orchestrator's search documents (indexingTemplates.ts)
  vespaMessageText: vespaMessageTextTemplate,
  vespaMessageLinks: vespaMessageLinksTemplate,
  vespaMessageHasLinks: vespaMessageHasLinksTemplate,
  vespaPlainText: vespaPlainTextTemplate,
  vespaTextChunks: vespaTextChunksTemplate,
  vespaTicketDescriptionClean: vespaTicketDescriptionCleanTemplate,
  vespaLabeledText: vespaLabeledTextTemplate,
  // a Brain page's generated sections (indexingTemplates.ts)
  brainGenerated: brainGeneratedTemplate,
  workflowText: workflowTextTemplate,
  workflowExpression: workflowExpressionTemplate,
  hmacSha256Hex: hmacSha256HexTemplate,
} as const;

export type ComposeTemplateName = keyof typeof COMPOSE_TEMPLATES;

export function isComposeTemplateName(name: unknown): name is ComposeTemplateName {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(COMPOSE_TEMPLATES, name);
}
