import { z } from 'zod';
import { UnreadableString, holdsUnreadableSchema, reveal, unreadableString } from './unreadable-string.js';
import { buildForwardedMessageContent, createForwardedMessageXml, parseForwardedMessageXml } from '../forwardedMessage.js';
import {
  addReplyToData,
  buildInitialMessageMd,
  parseRepliesMd,
  serializeParentMessageMd,
  serializeRepliesMd,
  serializeTicketMd,
} from '../utils/activityMetadataParser.js';
import type { ConversationAnchorType, TicketCardSummary } from '../utils/activityMetadataParser.js';
import type { MessageType } from '../zero/schema.js';
import { SlackBlockKitParser } from '../slack/blockKitParser.js';
import { applySlackHandleMentions, applySlackMentions, type SlackMentionTargets } from '../slack/mentions.js';
import { buildFlowFromBlockKit } from '../slack/flow.js';
import { flowFallbackLabel } from '../utils/flowCardLabel.js';
import { validateFlowDefinition } from '../validation/flowSchema.js';
import { sanitizeMessageContent } from '../sanitize/messageContent.js';
import type { SlackAttachment, SlackBlock } from '../slack/blockKitTypes.js';
import { applyCustomEmojis, type CustomEmojiRef } from '../utils/customEmoji.js';
import { getSlashCommandArtifactProjection, withSlashCommandArtifactEndedCall } from '../utils/slashCommandArtifact.js';
import { parseLinkPreviewMd, serializeMessagePreviewMd, type MessagePreviewData } from '../utils/linkPreviewParser.js';

export { defineComposeTemplate, type ComposeTemplate, type ComposeInputs, type ComposeResult } from './composeDefine.js';
import { defineComposeTemplate, type ComposeTemplate } from './composeDefine.js';
import { APP_MESSAGE_TEMPLATES } from './templates/appMessages.js';
import { AI_PROMPT_TEMPLATES } from './templates/aiPrompts.js';
import { MENTION_TEMPLATES } from './templates/mentions.js';
import { MAIL_TEMPLATES } from './templates/mail.js';

/**
 * A forwarded message's content (`ForwardedMessage` XML): built from the original message as the
 * server read it and the forwarder's optional text, so nothing in it comes from the client but
 * that text. Re-forwarding a forward forwards its optional text when it has one, else what it
 * forwarded (`buildForwardedMessageContent`).
 */
export const forwardedMessageTemplate = defineComposeTemplate({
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
  build: inputs =>
    buildForwardedMessageContent({
      original: {
        messageId: inputs.originalMessageId,
        senderId: inputs.originalSenderId,
        content: inputs.originalContent,
        createdAt: inputs.originalCreatedAt,
        conversationId: inputs.originalConversationId,
        msgType: inputs.originalMsgType,
      },
      originalSenderName: inputs.originalSenderName,
      originalChannelId: inputs.originalChannelId,
      optionalText: inputs.optionalText,
    }),
});

/**
 * An edited forward's content: the stored forward with its optional text replaced, everything it
 * forwards (the original's text, sender, date, ids) kept as stored. The client sends only the new
 * text, so an edit cannot change what the forward quotes. Refused when the stored content is not
 * a forward.
 */
export const forwardedMessageEditTemplate = defineComposeTemplate({
  name: 'forwardedMessageEdit',
  inputs: z.object({
    storedContent: unreadableString(),
    optionalText: unreadableString().nullable(),
  }),
  build: inputs => {
    const stored = parseForwardedMessageXml(inputs.storedContent);
    if (!stored) throw new Error('forwardedMessageEdit: the stored content is not a forwarded message');
    return createForwardedMessageXml({ ...stored, optionalText: inputs.optionalText || null });
  },
});

/** `conversations.initial_message_md`: the conversation's first message, as `buildInitialMessageMd` writes it. */
export const initialMessageMdTemplate = defineComposeTemplate({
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
  build: inputs => {
    const md = buildInitialMessageMd({ ...inputs, msgType: inputs.msgType as MessageType });
    if (md === null) throw new Error('initialMessageMd: no messageId');
    return md;
  },
});

/** `conversations.parent_message_md`: the message a thread or sub-ticket hangs off, as `serializeParentMessageMd` writes it. */
export const parentMessageMdTemplate = defineComposeTemplate({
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
  build: inputs => {
    const md = serializeParentMessageMd({
      ...inputs,
      msgType: inputs.msgType as MessageType,
      anchorType: inputs.anchorType as ConversationAnchorType | null | undefined,
    });
    if (md === null) throw new Error('parentMessageMd: no messageId');
    return md;
  },
});

/** `conversations.replies_md` with `replierId` added as the latest replier, as `addReplyToData` does. */
export const repliesMdAddReplierTemplate = defineComposeTemplate({
  name: 'repliesMdAddReplier',
  inputs: z.object({
    repliesMd: unreadableString().nullable(),
    replierId: z.string().min(1),
  }),
  build: inputs => {
    const md = serializeRepliesMd(addReplyToData(parseRepliesMd(inputs.repliesMd), inputs.replierId));
    if (md === null) throw new Error('repliesMdAddReplier: no repliers');
    return md;
  },
});

const slackUserTargetSchema = z.union([
  z.object({ id: z.string(), name: z.string(), email: z.string().optional(), picture: z.string().optional() }),
  z.object({ unknownName: z.string() }),
]);
const slackGroupTargetSchema = z.union([
  z.object({ id: z.string(), name: z.string(), alias: z.string().optional(), description: z.string().optional() }),
  z.object({ unknownName: z.string() }),
]);
const slackChannelTargetSchema = z.union([
  z.object({ id: z.string(), name: z.string(), isPrivate: z.boolean() }),
  z.object({ unknownName: z.string() }),
]);

/** What the Slack ids a message mentions refer to, as the backend looked them up (SlackMentionTargets). */
export const slackMentionTargetsSchema = z.object({
  users: z.record(z.string(), slackUserTargetSchema),
  groups: z.record(z.string(), slackGroupTargetSchema),
  channels: z.record(z.string(), slackChannelTargetSchema),
});

function encodeHtmlAttr(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** `value` with `replacements` applied to its JSON (stringified blocks / attachments); unchanged when empty. */
function mapJson<T>(value: T[] | undefined, apply: (json: string) => string): T[] | undefined {
  return value?.length ? (JSON.parse(apply(JSON.stringify(value))) as T[]) : undefined;
}

const customEmojiSchema = z.object({ name: z.string(), id: z.string() });

/** The native Xyne Apps chat API's HTML (chat/postMessage, updateMessage, postEphemeral): ChatController's processMessageContent. */
function appsStyleContent(text: string | undefined, attachments: SlackAttachment[] | undefined, mentions: SlackMentionTargets): string {
  return new SlackBlockKitParser().parse({
    text: text ? applySlackMentions(text, mentions, false) : undefined,
    attachments: mapJson(attachments, json => applySlackMentions(json, mentions, true)),
  });
}

/**
 * The Slack-compatible API's content (/apps/slack chat.postMessage, chat.update,
 * chat.postEphemeral): the Slack adapter's processContent, step by step.
 *
 * 1. Legacy handle mentions (`<@harry.sharma>`) rewritten by `handles` (postMessage only; `{}`
 *    elsewhere), in text, blocks and attachments.
 * 2. With blocks or attachments: a flow card (`<div data-flow-json>`) built with `idMaps`, else
 *    HTML (SlackBlockKitParser) with mentions applied.
 * 3. Text only: with `mrkdwn` not true, the text with mentions applied (no formatting); else the
 *    text as HTML.
 */
function slackStyleContent(
  inputs: {
    text: string | undefined;
    blocks: SlackBlock[] | undefined;
    attachments: SlackAttachment[] | undefined;
    mrkdwn: boolean | null;
    handles: Record<string, string>;
    idMaps: { users: Record<string, string>; groups: Record<string, string> };
    screenId: string;
    ephemeral?: { appId: string; token: string } | null;
  },
  mentions: SlackMentionTargets,
): string {
  const handles = inputs.handles;
  const text = inputs.text ? applySlackHandleMentions(inputs.text, handles) : undefined;
  const blocks = mapJson(inputs.blocks, json => applySlackHandleMentions(json, handles));
  const attachments = mapJson(inputs.attachments, json => applySlackHandleMentions(json, handles));

  if (blocks?.length || attachments?.length) {
    const flow = buildFlowFromBlockKit({ text, blocks, attachments }, inputs.idMaps, inputs.screenId);
    if (flow && inputs.ephemeral) {
      // As deliverEphemeralMessage's buildFlowContent: validated, the token in `data` (the
      // schema strips unknown top-level keys), appId and flow id as attributes.
      const valid = validateFlowDefinition(flow);
      if (!valid.success) throw new Error('botMessageContent: the flow card is not a valid flow');
      const flowJSON = { ...valid.data, data: { ...(valid.data.data ?? {}), __xyneFlowToken: inputs.ephemeral.token } };
      const flowId = valid.data.screenId ?? inputs.screenId;
      const escapedJSON = JSON.stringify(flowJSON).replace(/"/g, '&quot;');
      return `<div data-flow-json="${escapedJSON}" data-flow-appid="${encodeHtmlAttr(inputs.ephemeral.appId)}" data-flow-id="${encodeHtmlAttr(flowId)}">${encodeHtmlAttr(flowFallbackLabel(flowJSON))}</div>`;
    }
    if (flow) {
      const escapedJSON = JSON.stringify(flow).replace(/"/g, '&quot;');
      return `<div data-flow-json="${escapedJSON}">${encodeHtmlAttr(flowFallbackLabel(flow))}</div>`;
    }
    return new SlackBlockKitParser().parse({
      text: text ? applySlackMentions(text, mentions, false) : undefined,
      blocks: mapJson(blocks, json => applySlackMentions(json, mentions, true)),
      attachments: mapJson(attachments, json => applySlackMentions(json, mentions, true)),
    });
  }

  // mrkdwn:false disables formatting but Slack still resolves mention tokens
  if (inputs.mrkdwn !== true && text) return applySlackMentions(text, mentions, false);
  if (text) return new SlackBlockKitParser().parse({ text: applySlackMentions(text, mentions, false) });
  return '';
}

/**
 * What conversationService does to a message's content before storing it, for content it can
 * no longer read: trimmed, then custom emoji shortcodes as inline images (`emojis`, looked up
 * by the backend for the `emojiShortcodes` facts). Not for a flow card, as there.
 */
function asStored(content: string, emojis: readonly CustomEmojiRef[]): string {
  const trimmed = content.trim();
  return trimmed.includes('data-flow-json') ? trimmed : applyCustomEmojis(trimmed, emojis);
}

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
export const botMessageContentTemplate = defineComposeTemplate({
  name: 'botMessageContent',
  inputs: z.object({
    style: z.enum(['apps', 'slack']),
    text: unreadableString().nullable(),
    attachments: z.array(z.any()).nullable(),
    blocks: z.array(z.any()).nullable(),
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
  build: inputs => {
    const mentions = inputs.mentions as SlackMentionTargets;
    const text = inputs.text ?? undefined;
    const attachments = (inputs.attachments as SlackAttachment[] | null) ?? undefined;
    const content =
      inputs.style === 'apps'
        ? appsStyleContent(text, attachments, mentions)
        : slackStyleContent(
            {
              text,
              blocks: (inputs.blocks as SlackBlock[] | null) ?? undefined,
              attachments,
              mrkdwn: inputs.mrkdwn,
              handles: inputs.handles,
              idMaps: inputs.idMaps,
              screenId: inputs.screenId,
              ephemeral: inputs.ephemeral,
            },
            mentions,
          );
    return asStored(content, inputs.emojis);
  },
});

/**
 * A Xyne Apps message's content from markdown (`markdownText`, or `text` with contentFormat
 * markdown): the markdown, sanitized for storage (sanitizeMessageContent), then trimmed and its
 * custom emojis inlined, as conversationService does for plaintext; here so the encryption
 * service can build it from text it holds encrypted.
 */
export const markdownContentTemplate = defineComposeTemplate({
  name: 'markdownContent',
  inputs: z.object({ markdown: unreadableString(), emojis: z.array(customEmojiSchema) }),
  build: inputs => asStored(sanitizeMessageContent(inputs.markdown), inputs.emojis),
});

/** One part of a joinText value: plain text, or a sealed value with the steps applied to it. */
const joinTextPartSchema = z.union([
  z.string(),
  z.object({
    sealed: unreadableString().nullable(),
    /**
     * Applied in order to the sealed value's text: trim, escapeHtml (for HTML output), stripHtml
     * (HTML to readable plain text), stripTags (only the tags removed, as `cleanContent` always was).
     */
    steps: z.array(z.enum(['trim', 'escapeHtml', 'stripHtml', 'stripTags'])).optional(),
    /** Cut to this many characters after the steps. */
    maxLength: z.number().int().positive().optional(),
    /** Used when the sealed value is null or empty after the steps. */
    fallback: z.string().optional(),
  }),
]);

/**
 * HTML to plain text, as the backend did for desk tickets and previews: block ends and line breaks
 * become spaces, tags go, the common entities are decoded, whitespace is collapsed and trimmed.
 */
const stripHtmlText = (text: string) => {
  // Tags removed until none is left (`<<b>script>` cannot rebuild one); `&amp;` decoded last
  // (`&amp;lt;` stays `&lt;`).
  let stripped = text.replace(/<\/(p|div|li|h[1-6])>|<br\s*\/?>/gi, ' ');
  for (let previous = ''; previous !== stripped; ) {
    previous = stripped;
    stripped = stripped.replace(/<[^>]*>/g, '');
  }
  return stripped
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
};

const escapeHtmlText = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/**
 * Text built from plain parts and sealed values, for values the backend builds but must not read:
 * a recording's file name from the call title, a canvas title ("Detailed Summary - <title>"), a
 * scheduled message's body, an activity line. Each sealed part can be trimmed, HTML-escaped, cut
 * and given a fallback; the result is encrypted again, so the text never comes back.
 */
export const joinTextTemplate = defineComposeTemplate({
  name: 'joinText',
  inputs: z.object({ parts: z.array(joinTextPartSchema), maxLength: z.number().int().positive().optional() }),
  build: inputs => {
    const text = inputs.parts
      .map(part => {
        if (typeof part === 'string') return part;
        let value = (part.sealed as unknown as string | null) ?? '';
        for (const step of part.steps ?? []) {
          value =
            step === 'trim' ? value.trim()
            : step === 'stripHtml' ? stripHtmlText(value)
            : step === 'stripTags' ? value.replace(/<[^>]*>/g, '')
            : escapeHtmlText(value);
        }
        if (part.maxLength !== undefined) value = value.slice(0, part.maxLength);
        return value === '' && part.fallback !== undefined ? part.fallback : value;
      })
      .join('');
    return inputs.maxLength !== undefined ? text.slice(0, inputs.maxLength) : text;
  },
});

/**
 * `conversations.ticket_md`: the ticket card snapshot (serializeTicketMd), sealed because it
 * carries the ticket's description. Everything else in it is plain ticket data.
 */
export const ticketMdTemplate = defineComposeTemplate({
  name: 'ticketMd',
  inputs: z.object({
    id: z.string().min(1),
    title: z.string().nullable().optional(),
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
  }),
  build: inputs => {
    const md = serializeTicketMd(inputs as unknown as TicketCardSummary);
    if (md === null) throw new Error('ticketMd: no ticket id');
    return md;
  },
});

/**
 * A ticket's DESCRIPTION activity value: `{ field: 'description', oldValue, newValue }` as one
 * JSON text, built from the sealed descriptions and encrypted once as a whole (TicketActivity.value
 * on DESCRIPTION rows is sealed; every other activity row is plain JSON).
 */
export const descriptionActivityTemplate = defineComposeTemplate({
  name: 'descriptionActivity',
  inputs: z.object({
    oldValue: unreadableString().nullable(),
    newValue: unreadableString().nullable(),
  }),
  build: inputs => JSON.stringify({ field: 'description', oldValue: inputs.oldValue ?? null, newValue: inputs.newValue ?? null }),
});

/**
 * A slash-command artifact message's content with the summary of its finished call baked into
 * its FlowJSON (withSlashCommandArtifactEndedCall); the content unchanged when it is not an
 * artifact card.
 */
export const slashArtifactEndedCallTemplate = defineComposeTemplate({
  name: 'slashArtifactEndedCall',
  inputs: z.object({ content: unreadableString(), endedCall: z.record(z.string(), z.unknown()) }),
  build: inputs =>
    withSlashCommandArtifactEndedCall(inputs.content as unknown as string, inputs.endedCall as never) ?? (inputs.content as unknown as string),
});

/** `message_artifacts.messagePreview`: the artifact card's body text (getSlashCommandArtifactProjection); '' when none. */
export const slashArtifactPreviewTemplate = defineComposeTemplate({
  name: 'slashArtifactPreview',
  inputs: z.object({ content: unreadableString() }),
  build: inputs => getSlashCommandArtifactProjection(inputs.content as unknown as string)?.messagePreview ?? '',
});

/**
 * `messages.link_preview_md` for a link to another message (serializeMessagePreviewMd): the linked
 * message's sealed content (cut to `contentMaxLength`), its attachments' sealed names (in the order
 * of `preview.attachments`), its ticket's sealed description and its own link preview (nested).
 * `preview` carries every other, plain field of MessagePreviewData.
 */
export const messagePreviewMdTemplate = defineComposeTemplate({
  name: 'messagePreviewMd',
  inputs: z.object({
    preview: z.record(z.string(), z.unknown()),
    content: unreadableString(),
    contentMaxLength: z.number().int().positive().optional(),
    attachmentNames: z.array(unreadableString()).optional(),
    ticketDescription: unreadableString().nullable().optional(),
    nestedLinkPreviewMd: unreadableString().nullable().optional(),
  }),
  build: inputs => {
    const preview = inputs.preview as unknown as MessagePreviewData;
    const content = inputs.content as unknown as string;
    const names = (inputs.attachmentNames ?? []) as unknown as string[];
    const nested = inputs.nestedLinkPreviewMd ? parseLinkPreviewMd(inputs.nestedLinkPreviewMd as unknown as string) : null;
    const md = serializeMessagePreviewMd({
      ...preview,
      content: inputs.contentMaxLength ? content.slice(0, inputs.contentMaxLength) : content,
      ...(preview.attachments ? { attachments: preview.attachments.map((a, i) => ({ ...a, originalFilename: names[i] ?? '' })) } : {}),
      ...(preview.ticket ? { ticket: { ...preview.ticket, description: (inputs.ticketDescription as unknown as string | null) ?? '' } } : {}),
      ...(nested ? { nestedLinkPreview: nested as unknown as Record<string, unknown> } : {}),
    });
    if (md === null) throw new Error('messagePreviewMd: no messageId or url');
    return md;
  },
});

/** Every compose template, by name: the names the encryption service and the transformer accept. */
export const COMPOSE_TEMPLATES = {
  forwardedMessage: forwardedMessageTemplate,
  forwardedMessageEdit: forwardedMessageEditTemplate,
  initialMessageMd: initialMessageMdTemplate,
  parentMessageMd: parentMessageMdTemplate,
  repliesMdAddReplier: repliesMdAddReplierTemplate,
  botMessageContent: botMessageContentTemplate,
  markdownContent: markdownContentTemplate,
  joinText: joinTextTemplate,
  ticketMd: ticketMdTemplate,
  descriptionActivity: descriptionActivityTemplate,
  slashArtifactEndedCall: slashArtifactEndedCallTemplate,
  slashArtifactPreview: slashArtifactPreviewTemplate,
  messagePreviewMd: messagePreviewMdTemplate,
  ...APP_MESSAGE_TEMPLATES,
  ...AI_PROMPT_TEMPLATES,
  ...MENTION_TEMPLATES,
  ...MAIL_TEMPLATES,
} as const;

export type ComposeTemplateName = keyof typeof COMPOSE_TEMPLATES;

export function isComposeTemplateName(name: unknown): name is ComposeTemplateName {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(COMPOSE_TEMPLATES, name);
}

/**
 * Runs template `name` on `inputs` as they arrive over the wire (unreadable fields as plain
 * strings): validated against the template's shape, then built. The transformer's one entry
 * point; the backend runs it too, on the values it holds, when database encryption is off.
 * Throws on an unknown template or inputs that do not match.
 */
export function runComposeTemplate(name: string, inputs: unknown): string {
  if (!isComposeTemplateName(name)) throw new Error(`unknown compose template "${name}"`);
  const template: ComposeTemplate = COMPOSE_TEMPLATES[name];
  const parsed = template.inputs.parse(inputs) as Record<string, unknown>;
  const plain: Record<string, unknown> = { ...parsed };
  for (const field of template.unreadableFields) plain[field] = openForTemplate(parsed[field]);
  return template.build(plain as z.input<typeof template.inputs>);
}

/** A parsed input with every UnreadableString in it (at any depth) as the string it holds. */
function openForTemplate(value: unknown): unknown {
  if (value instanceof UnreadableString) return reveal(value);
  if (Array.isArray(value)) return value.map(openForTemplate);
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, openForTemplate(item)]));
  }
  return value;
}
