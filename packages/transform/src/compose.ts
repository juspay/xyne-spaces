/**
 * Every compose template's build, by template name. The declarations (name, inputs) are in
 * @xyne/spec (contract/composeTemplates.ts); `COMPOSE_BUILDERS` must have exactly one build per
 * declared template (a missing or unknown name is a compile error). Builds get the inputs with the
 * unreadable fields as their plain values, return a value of the template's output type, and must
 * be pure: same inputs, same output.
 */
import { addReplyToData, buildInitialMessageMd, parseInitialMessageMd, parseRepliesMd, serializeParentMessageMd, serializeRepliesMd, serializeTicketMd, type ConversationAnchorType, type TicketCardSummary } from './utils/activityMetadataParser.js';
import { renderCallInvitationHtml } from './utils/callInvitation.js';
import { buildForwardedMessageContent, createForwardedMessageXml, parseForwardedMessageXml } from './utils/forwardedMessage.js';
import { parseLinkPreviewMd, serializeMessagePreviewMd, type MessagePreviewData } from './utils/linkPreviewParser.js';
import { markAppActionActioned, markPulseItemAsSent, replaceTicketSuggestionWithCreated, updatePulseMerchant } from './utils/messageFrontmatter.js';
import { getSlashCommandArtifactProjection, withSlashCommandArtifactEndedCall } from './utils/slashCommandArtifact.js';
import { sanitizeMessageContent } from './utils/sanitize.js';
import { type SlackAttachment, type SlackBlock } from './utils/slack/blockKitTypes.js';
import { type SlackMentionTargets } from './utils/slack/mentions.js';
import { buildCallInvitationIcs } from './utils/callInvitationIcs.js';
import { extractFlowJSONFromHtml, resolveMentionsFromHtml } from './utils/appCommandMessage.js';
import { RADAR_EDITOR_HTML, RADAR_THREAD_PREVIEW_CHARS, applySteps, appsStyleContent, asStored, escapeHtmlText, isStrippedControl, joinMailText, slackStyleContent, stripJoinedHtmlText, summaryReplyPoints, text } from './utils/composeHelpers.js';
import { applyCustomEmojis, type CustomEmojiRef } from './utils/customEmoji.js';
import { fillPriorityPrompt, formatSummaryPrompt, stripHtmlText } from './utils/llmPromptText.js';
import { buildMailMime, textToBase64, toBase64Url } from './utils/mailMime.js';
import { UNKNOWN_GROUP_MARKER, replaceUnknownGroupMentions } from './utils/unknownGroupMentions.js';
import { buildCallSummary } from './utils/callSummary.js';
import { type MessageType } from '@xyne/spec';
import { AnyUnreadable, COMPOSE_TEMPLATES, decodePlaintext, encodePlaintext, isComposeTemplateName, unreadableKindOf, type ComposeOutput, type ComposeTemplate, type ComposeTemplateName, type KindValue } from '@xyne/spec';
import type { z } from 'zod';

type ComposeBuilders = { [N in ComposeTemplateName]: (inputs: z.input<(typeof COMPOSE_TEMPLATES)[N]['inputs']>) => ComposeOutput<(typeof COMPOSE_TEMPLATES)[N]> };

export const COMPOSE_BUILDERS: ComposeBuilders = {
  canvasMarkdown: inputs => JSON.stringify({ markdown: inputs.markdown }),
  callSummary: inputs => JSON.stringify(buildCallSummary(inputs)),
  // ─── compose ─────────────────────────────────────────────────────────────────────────────────
  forwardedMessage: inputs =>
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
  forwardedMessageEdit: inputs => {
    const stored = parseForwardedMessageXml(inputs.storedContent);
    if (!stored) throw new Error('forwardedMessageEdit: the stored content is not a forwarded message');
    return createForwardedMessageXml({ ...stored, optionalText: inputs.optionalText || null });
  },
  initialMessageMd: inputs => {
    const md = buildInitialMessageMd({ ...inputs, msgType: inputs.msgType as MessageType });
    if (md === null) throw new Error('initialMessageMd: no messageId');
    return md;
  },
  parentMessageMd: inputs => {
    const md = serializeParentMessageMd({
      ...inputs,
      msgType: inputs.msgType as MessageType,
      anchorType: inputs.anchorType as ConversationAnchorType | null | undefined,
    });
    if (md === null) throw new Error('parentMessageMd: no messageId');
    return md;
  },
  repliesMdAddReplier: inputs => {
    const md = serializeRepliesMd(addReplyToData(parseRepliesMd(inputs.repliesMd), inputs.replierId));
    if (md === null) throw new Error('repliesMdAddReplier: no repliers');
    return md;
  },
  botMessageContent: inputs => {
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
  markdownContent: inputs => asStored(sanitizeMessageContent(inputs.markdown), inputs.emojis),
  joinText: inputs => {
    const text = inputs.parts
      .map(part => {
        if (typeof part === 'string') return part;
        let value = (part.sealed as unknown as string | null) ?? '';
        for (const step of part.steps ?? []) {
          value =
            step === 'trim' ? value.trim()
            : step === 'stripHtml' ? stripJoinedHtmlText(value)
            : step === 'stripTags' ? value.replace(/<[^>]*>/g, '')
            : escapeHtmlText(value);
        }
        if (part.maxLength !== undefined) value = value.slice(0, part.maxLength);
        return value === '' && part.fallback !== undefined ? part.fallback : value;
      })
      .join('');
    return inputs.maxLength !== undefined ? text.slice(0, inputs.maxLength) : text;
  },
  ticketMd: inputs => {
    const md = serializeTicketMd(inputs as unknown as TicketCardSummary);
    if (md === null) throw new Error('ticketMd: no ticket id');
    return md;
  },
  descriptionActivity: inputs => JSON.stringify({ field: 'description', oldValue: inputs.oldValue ?? null, newValue: inputs.newValue ?? null }),
  slashArtifactEndedCall: inputs =>
    withSlashCommandArtifactEndedCall(inputs.content as unknown as string, inputs.endedCall as never) ?? (inputs.content as unknown as string),
  slashArtifactPreview: inputs => getSlashCommandArtifactProjection(inputs.content as unknown as string)?.messagePreview ?? '',
  messagePreviewMd: inputs => {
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
  // ─── appMessages ─────────────────────────────────────────────────────────────────────────────
  storedMessageContent: inputs => {
    const trimmed = text(inputs.content).trim();
    return trimmed.includes('data-flow-json') ? trimmed : applyCustomEmojis(trimmed, inputs.emojis as CustomEmojiRef[]);
  },
  appShortcutFlowJson: inputs => {
    const flowJSON = extractFlowJSONFromHtml(text(inputs.content));
    return flowJSON ? JSON.stringify(flowJSON) : '';
  },
  appShortcutText: inputs => resolveMentionsFromHtml(text(inputs.content)),
  ticketSuggestionCreated: inputs => replaceTicketSuggestionWithCreated(text(inputs.content), inputs.suggestionId, inputs.ticket),
  pulseItemSent: inputs => markPulseItemAsSent(text(inputs.content), inputs.itemId, inputs.sentAt),
  pulseMerchant: inputs => updatePulseMerchant(text(inputs.content), inputs.localMerchantId, inputs.update),
  appActionActioned: inputs => markAppActionActioned(text(inputs.content), inputs.actionId, inputs.actionedAt),
  botMentionQuestionHtml: inputs =>
    text(inputs.content).replace(new RegExp(`<span[^>]*data-user-id="${inputs.botUserId}"[^>]*>@[^<]*</span>`, 'g'), ''),
  botStreamText: ({ reply }) => {
    let full = '';
    const flush = (lines: string[]) => {
      let data: string | undefined;
      for (const line of lines) {
        if (line.startsWith('data:')) data = line.slice(5).trim();
      }
      if (data === undefined || data === '' || data === '[DONE]') return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        full += data;
        return;
      }
      if (parsed && typeof parsed === 'object' && typeof (parsed as { content?: unknown }).content === 'string') {
        full += (parsed as { content: string }).content;
      }
    };
    let message: string[] = [];
    for (const raw of (reply as unknown as string).split('\n')) {
      const line = raw.trim();
      if (!line) {
        if (message.length > 0) flush(message);
        message = [];
        continue;
      }
      if (line.startsWith('event:') || line.startsWith('data:')) message.push(line);
    }
    if (message.length > 0) flush(message);
    return full;
  },
  // ─── aiPrompts ───────────────────────────────────────────────────────────────────────────────
  quotedCandidateQuestion: inputs => {
    const sealedPart = (text: string, maxLength: number | undefined): string => {
      const plain = stripHtmlText(text);
      return maxLength !== undefined && plain.length > maxLength ? `${plain.slice(0, maxLength)}...` : plain;
    };
    const [opening, ...replies] = ((inputs.messages ?? []) as unknown as string[]).map(stripHtmlText).filter(Boolean);
    const text = opening
      ? [`Opening message: ${opening}`, ...replies.map((r, i) => `Reply ${i + 1}: ${r}`)].join('\n')
      : inputs.lines
          .map(line =>
            line
              .map(part => (typeof part === 'string' ? part : sealedPart(part.sealed as unknown as string, part.maxLength)))
              .join(''),
          )
          .filter(Boolean)
          .join('\n');
    const clipped = inputs.maxChars !== undefined && text.length > inputs.maxChars ? `${text.slice(0, inputs.maxChars)}…` : text;
    const quoted = clipped.replace(/"{3,}/g, '"').replace(/`/g, "'");
    return `${inputs.header}:\n"""\n${quoted}\n"""\n${inputs.question}`;
  },
  radarThreadPreview: inputs => {
    const md = inputs.md as unknown as string;
    const source = md.trimStart().startsWith(':::initialMessage') ? parseInitialMessageMd(md)?.content || md : md;
    const isHtml = !source.trimStart().startsWith(':::initialMessage') && RADAR_EDITOR_HTML.test(source);
    const text = isHtml ? stripHtmlText(source.slice(0, RADAR_THREAD_PREVIEW_CHARS * 10)) : source;
    return text.slice(0, RADAR_THREAD_PREVIEW_CHARS);
  },
  sealedJson: inputs => {
    const root = JSON.parse(JSON.stringify(inputs.skeleton ?? null)) as unknown;
    for (const leaf of inputs.sealed) {
      let node = root as Record<string | number, unknown> | null;
      for (const key of leaf.path.slice(0, -1)) {
        node = (node?.[key] ?? null) as Record<string | number, unknown> | null;
      }
      if (!node || typeof node !== 'object') throw new Error('sealedJson: path not in skeleton');
      const key = leaf.path[leaf.path.length - 1];
      if (leaf.parts) {
        const joined = leaf.parts
          .map(part =>
            typeof part === 'string'
              ? part
              : applySteps((part.sealed as unknown as string | null) ?? '', part.steps, part.maxLength),
          )
          .join('');
        node[key] = applySteps(joined, leaf.steps, leaf.maxLength);
        continue;
      }
      const text = (leaf.value as unknown as string | null | undefined) ?? null;
      node[key] = text === null ? null : applySteps(text, leaf.steps, leaf.maxLength);
    }
    return JSON.stringify(root, null, inputs.indent);
  },
  summaryPrompt: inputs =>
    formatSummaryPrompt(
      inputs.messages.map(message => ({
        authorName: message.authorName,
        createdAtMs: message.createdAtMs,
        hasAttachment: message.hasAttachment,
        content: (message.content as unknown as string | null | undefined) ?? message.plainContent ?? '',
      })),
      inputs.summarizationType,
      inputs.searchQuery,
    ),
  priorityPrompt: inputs =>
    fillPriorityPrompt(inputs.customPrompt as unknown as string | null, inputs.defaultPrompt, inputs.subject, inputs.body),
  proactivityText: inputs => {
    const text = stripHtmlText(inputs.content as unknown as string);
    const clipped = text.length > inputs.max ? `${text.slice(0, inputs.max)}…` : text;
    return inputs.form === 'clip' ? clipped : clipped.replace(/"{3,}/g, '"').replace(/`/g, "'");
  },
  promptText: inputs => {
    let text = inputs.text as unknown as string;
    if (inputs.trim) text = text.trim();
    // Control characters other than tab, newline and carriage return (by code, so no regex holds them).
    if (inputs.stripControl) text = [...text].filter((c) => !isStrippedControl(c.charCodeAt(0))).join('');
    if (inputs.maxLength !== undefined && text.length > inputs.maxLength) {
      text = `${text.slice(0, inputs.maxLength)}${inputs.ellipsis ? '…' : ''}`;
    }
    return text;
  },
  recapSummary: (inputs) => {
    const { points: replyPoints } = summaryReplyPoints(inputs.reply as unknown as string, 'recapSummary');
    const points = replyPoints.map(({ text, citationIndex }) => {
      const target = inputs.targets[String(citationIndex)] ?? {};
      return {
        text,
        messageId: target.messageId || undefined,
        conversationId: target.conversationId || undefined,
        citationIndex,
        entityType: target.entityType,
        canvasId: target.canvasId || undefined,
        callId: target.callId || undefined,
        ticketId: target.ticketId || undefined,
        channelId: target.channelId || undefined,
      };
    });
    return JSON.stringify({ points, messageCount: inputs.messageCount });
  },
  summaryOutput: (inputs) => {
    const { summary, points } = summaryReplyPoints(inputs.reply as unknown as string, 'summaryOutput');
    const keyPoints = points.map(({ text, citationIndex }) => {
      const entity = inputs.entities[String(citationIndex)];
      if (entity) {
        return {
          point: text,
          citation: {
            messageIndex: citationIndex,
            messageId: entity.messageId || '',
            conversationId: entity.conversationId,
            channelId: entity.channelId,
            entityType: entity.entityType,
            entityId: entity.entityId,
            canvasId: entity.canvasId,
            callId: entity.callId,
            ticketId: entity.ticketId,
            isTicket: entity.entityType === 'ticket',
          },
        };
      }
      return { point: text, citation: { messageIndex: citationIndex, messageId: inputs.messageIds[String(citationIndex)] || '' } };
    });
    return JSON.stringify({
      summary: summary || '',
      keyPoints,
      participantCount: inputs.participantCount,
      messageCount: inputs.messageCount,
    });
  },
  // ─── mentions ────────────────────────────────────────────────────────────────────────────────
  unknownGroupMentions: (inputs) => replaceUnknownGroupMentions(inputs.html, inputs.groups),
  unknownGroupProbe: (inputs) => inputs.html.split(UNKNOWN_GROUP_MARKER).join(''),
  // ─── mail ────────────────────────────────────────────────────────────────────────────────────
  mailText: (inputs) => {
    const text = joinMailText(inputs.parts);
    return inputs.encoding === 'base64' ? textToBase64(text) : text;
  },
  callInvitationHtml: (inputs) =>
    renderCallInvitationHtml({
      title: joinMailText(inputs.title),
      startsAt: new Date(inputs.startsAt),
      endsAt: new Date(inputs.endsAt),
      timezone: inputs.timezone,
      organizerName: inputs.organizerName,
      organizerEmail: inputs.organizerEmail,
      ...(inputs.orgName !== undefined && { orgName: inputs.orgName }),
      joinUrl: inputs.joinUrl,
      userBodyHtml: joinMailText(inputs.userBodyHtml),
      ...(inputs.heading !== undefined && { heading: inputs.heading }),
      ...(inputs.hideJoin !== undefined && { hideJoin: inputs.hideJoin }),
    }),
  callInvitationIcs: (inputs) => {
    const title = joinMailText(inputs.title);
    return buildCallInvitationIcs({
      uid: inputs.uid,
      title,
      startsAt: new Date(inputs.startsAt),
      endsAt: new Date(inputs.endsAt),
      stampedAt: new Date(inputs.stampedAt),
      organizerName: inputs.organizerName,
      organizerEmail: inputs.organizerEmail,
      attendeeEmails: inputs.attendeeEmails,
      description: `You have been invited to "${title}" by ${inputs.organizerName}.`,
      joinUrl: inputs.joinUrl,
    });
  },
  mailMime: (inputs) => {
    const raw = buildMailMime({
      from: inputs.from,
      to: inputs.to,
      ...(inputs.cc && { cc: inputs.cc }),
      ...(inputs.replyTo !== undefined && { replyTo: inputs.replyTo }),
      ...(inputs.inReplyTo !== undefined && { inReplyTo: inputs.inReplyTo }),
      ...(inputs.references !== undefined && { references: inputs.references }),
      subject: joinMailText(inputs.subject),
      html: joinMailText(inputs.html),
      ...(inputs.text && { text: joinMailText(inputs.text) }),
      attachments: (inputs.attachments ?? []).map((attachment) => ({
        name: joinMailText(attachment.name),
        contentType: attachment.contentType,
        ...(attachment.cid !== undefined && { cid: attachment.cid }),
        content: 'base64' in attachment.content ? { base64: attachment.content.base64 } : { text: joinMailText(attachment.content.text) },
      })),
      boundaryKey: inputs.boundaryKey,
      messageId: inputs.messageId,
      date: inputs.date,
    });
    return toBase64Url(textToBase64(raw));
  },
};

/**
 * Runs template `name` on `inputs` as they arrive over the wire (each unreadable value as its
 * plaintext, `encodePlaintext` of its kind, at any depth): each is decoded and must be of the kind
 * its schema declares, the inputs are validated against the template's declared inputs, then
 * built. Returns the result as plaintext of the template's output kind. The transformer's one
 * entry point; the backend runs it too, on the values it holds, when database encryption is off.
 * Throws on an unknown template, inputs that do not match, or a value of another kind.
 */
export function runComposeTemplate(name: string, inputs: unknown): string {
  if (!isComposeTemplateName(name)) throw new Error(`unknown compose template "${name}"`);
  const template: ComposeTemplate = COMPOSE_TEMPLATES[name];
  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) throw new Error(`compose ${name}: inputs must be an object`);
  const decoded: Record<string, unknown> = { ...(inputs as Record<string, unknown>) };
  for (const field of template.unreadableFields) decoded[field] = decodeArrived(`compose ${name}: ${field}`, template.inputs.shape[field], decoded[field]);
  const parsed = template.inputs.parse(decoded) as Record<string, unknown>;
  const plain: Record<string, unknown> = { ...parsed };
  for (const field of template.unreadableFields) plain[field] = asArrived(parsed[field], decoded[field]);
  const built = (COMPOSE_BUILDERS[name] as (inputs: unknown) => unknown)(plain);
  return encodePlaintext(template.output, built as KindValue[typeof template.output]);
}

type SchemaDef = { type?: string; innerType?: unknown; element?: unknown; shape?: Record<string, unknown>; options?: unknown[] };

const defOf = (schema: unknown): SchemaDef | undefined => (schema as { def?: SchemaDef } | undefined)?.def;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;

/**
 * `value` with every unreadable value in it decoded from its plaintext (`decodePlaintext`), found by
 * walking `schema` alongside it: a marked schema's value must decode to the kind it is marked with.
 * A union is walked through the option the value's shape fits: a marked option for a string, the
 * first object option whose fields cover the value's for an object.
 */
function decodeArrived(where: string, schema: unknown, value: unknown): unknown {
  const kind = unreadableKindOf(schema);
  if (kind) {
    if (typeof value !== 'string') return value;
    const plaintext = decodePlaintext(value);
    if (plaintext.kind !== kind) throw new Error(`${where} is ${plaintext.kind}, the template takes ${kind}`);
    return plaintext.value;
  }
  const def = defOf(schema);
  switch (def?.type) {
    case 'optional':
    case 'nullable':
    case 'default':
    case 'readonly':
      return decodeArrived(where, def.innerType, value);
    case 'array':
      return Array.isArray(value) ? value.map((item) => decodeArrived(where, def.element, item)) : value;
    case 'object': {
      if (!isPlainObject(value)) return value;
      const shape = def.shape ?? {};
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key in shape ? decodeArrived(where, shape[key], item) : item]));
    }
    case 'union': {
      const options = def.options ?? [];
      const option =
        typeof value === 'string'
          ? options.find((candidate) => unreadableKindOf(candidate))
          : isPlainObject(value)
            ? options.find((candidate) => {
                const shape = defOf(candidate)?.type === 'object' ? defOf(candidate)?.shape : undefined;
                return shape !== undefined && Object.keys(value).every((key) => key in shape);
              })
            : undefined;
      return option === undefined ? value : decodeArrived(where, option, value);
    }
    default:
      return value;
  }
}

/**
 * A parsed input with every Unreadable in it (at any depth) replaced by the decoded value that
 * arrived at the same place: parsing wraps the unreadable fields, and the builds need the plain
 * values. Transform never opens a value: the backend opens them at its doors (@xyne/spec
 * openForEncryptionService) before they reach this runner.
 */
function asArrived(parsed: unknown, arrived: unknown): unknown {
  if (parsed instanceof AnyUnreadable) return arrived;
  if (Array.isArray(parsed)) {
    return parsed.map((item, index) => asArrived(item, Array.isArray(arrived) ? arrived[index] : undefined));
  }
  if (isPlainObject(parsed)) {
    const from = arrived && typeof arrived === 'object' ? (arrived as Record<string, unknown>) : {};
    return Object.fromEntries(Object.entries(parsed).map(([key, item]) => [key, asArrived(item, from[key])]));
  }
  return parsed;
}
