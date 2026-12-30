/**
 * Every compose template's build, by template name. The declarations (name, inputs) are in
 * @xyne/spec (contract/composeTemplates.ts); `COMPOSE_BUILDERS` must have exactly one build per
 * declared template (a missing or unknown name is a compile error). Builds get the inputs with the
 * unreadable fields as plain strings and must be pure: same inputs, same output.
 */
import { marked } from 'marked';
import { stripCitations } from './utils/citations.js';
import { emailTicketTitle } from './utils/deskEmail.js';
import { buildTelephonyCallBody, deskEmailTagContext, replyQuoteHtml, stripReplyPrefix, telephonyCallSummary } from './utils/deskEmail.js';
import { htmlToSlackMrkdwn } from './utils/slack/htmlToMrkdwn.js';
import { addReplyToData, buildInitialMessageMd, parseInitialMessageMd, parseRepliesMd, serializeParentMessageMd, serializeRepliesMd, serializeSubTicketsMd, serializeTicketMd, type ConversationAnchorType, type TicketCardSummary } from './utils/activityMetadataParser.js';
import { gmailMessageText, parseGmailMessage } from './utils/gmailMessage.js';
import { renderCallInvitationHtml } from './utils/callInvitation.js';
import { buildForwardedMessageContent, createForwardedMessageXml, parseForwardedMessageXml } from './utils/forwardedMessage.js';
import { parseLinkPreviewMd, serializeLinkPreviewMd, serializeMessagePreviewMd, type MessagePreviewData } from './utils/linkPreviewParser.js';
import { markAppActionActioned, markPulseItemAsSent, replaceTicketSuggestionWithCreated, updatePulseMerchant } from './utils/messageFrontmatter.js';
import { getSlashCommandArtifactProjection, withSlashCommandArtifactEndedCall } from './utils/slashCommandArtifact.js';
import { sanitizeMessageContent } from './utils/sanitize.js';
import { type SlackAttachment, type SlackBlock } from './utils/slack/blockKitTypes.js';
import { type SlackMentionTargets } from './utils/slack/mentions.js';
import { buildCallInvitationIcs } from './utils/callInvitationIcs.js';
import { extractFlowJSONFromHtml, resolveMentionsFromHtml } from './utils/appCommandMessage.js';
import { buildAppFlowMessage } from './utils/appFlowMessage.js';
import { RADAR_EDITOR_HTML, RADAR_THREAD_PREVIEW_CHARS, applySteps, appsStyleContent, asStored, escapeHtmlText, isStrippedControl, joinMailText, slackStyleContent, stripJoinedHtmlText, summaryReplyPoints, text } from './utils/composeHelpers.js';
import { applyCustomEmojis, type CustomEmojiRef } from './utils/customEmoji.js';
import { livekitToken, livekitWebhook } from './utils/livekit.js';
import { fillPriorityPrompt, formatSummaryPrompt, stripHtmlText } from './utils/llmPromptText.js';
import { outermostJsonObject } from './extract.js';
import { base64ToBytes, buildMailMime, bytesToBase64, textToBase64, toBase64Url } from './utils/mailMime.js';
import { UNKNOWN_GROUP_MARKER, replaceUnknownGroupMentions } from './utils/unknownGroupMentions.js';
import { buildCallSummary } from './utils/callSummary.js';
import { blocksToMarkdown, docOf, getServerEditor, rebuildDocDiff, replaceBodyDiff, restoreCustomBlocks, withServerEditor, YSWEET_XML_FRAGMENT } from './utils/canvas.js';
import { canonicalBlocks } from './utils/canonicalBlocks.js';
import { extractLinksFromContent } from './indexing/messageLinks.js';
import { extractPlainTextFromHtml, messagePlainText } from './indexing/messageText.js';
import { chunkPlainText, cleanTicketDescriptionHtml } from './indexing/ticketText.js';
import { upsertManagedDescription } from './utils/calendarDescription.js';
import { buildSealedTranscriptDocument } from './utils/transcriptFormat.js';
import { linkPreviewFromHtml } from './utils/linkPreviewPage.js';
import { buildKeywordMatches, buildNotificationPreview } from './utils/notificationPreview.js';
import { hmacSha256Hex } from './utils/hmacSha256Hex.js';
import { fillWorkflowText } from './utils/workflowText.js';
import { evaluateWorkflowExpression } from './utils/workflowExpression.js';
import { type MessageType } from '@xyne/spec';
import { COMPOSE_TEMPLATES, UnreadableString, isComposeTemplateName, type ComposeTemplate, type ComposeTemplateName } from '@xyne/spec';

/** A sealed Slack `attachments` / `blocks` part (JSON text) as the array the bot sent; undefined when absent or not an array. */
function parseSlackPart<T>(value: unknown): T[] | undefined {
  if (typeof value !== 'string' || value === '') return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : undefined;
  } catch {
    return undefined;
  }
}
import type { z } from 'zod';

type ComposeBuilders = { [N in ComposeTemplateName]: (inputs: z.input<(typeof COMPOSE_TEMPLATES)[N]['inputs']>) => string | Promise<string> };

// Canvas templates: `doc` is a y-sweet doc and `update` a change to it, both Yjs v1, base64.
const stateOf = (doc: string) => base64ToBytes(doc);
const blocksOf = (state: Uint8Array) => getServerEditor().yDocToBlocks(docOf(state), YSWEET_XML_FRAGMENT) as unknown[];
const withMarkdown = async (blocks: unknown[]) => ({ blocks: canonicalBlocks(blocks), markdown: await blocksToMarkdown(blocks) });
const parseMarkdown = async (markdown: string) => (await getServerEditor().tryParseMarkdownToBlocks(markdown)) as unknown[];

export const COMPOSE_BUILDERS: ComposeBuilders = {
  canvasSealedYsweetDoc: async ({ doc }) => JSON.stringify(await withMarkdown(blocksOf(stateOf(doc)))),
  canvasPlainBlockNote: async ({ blocks, doc }) => JSON.stringify({
    ...(await withMarkdown(blocks)),
    ...(doc === undefined ? {} : { update: bytesToBase64(replaceBodyDiff(stateOf(doc), blocks)) }),
  }),
  canvasSealedMarkdown: async ({ markdown, blocks, doc }) =>
    JSON.stringify({ update: bytesToBase64(replaceBodyDiff(stateOf(doc), blocks ?? (await parseMarkdown(markdown)))) }),
  canvasMarkdownEdit: async ({ markdown, doc }) => {
    const state = stateOf(doc);
    const parsed = await withServerEditor(editor => editor.tryParseMarkdownToBlocks(markdown));
    const blocks = restoreCustomBlocks(parsed as never, blocksOf(state) as never);
    if (blocks.length === 0 && markdown.trim()) throw new Error('canvasMarkdownEdit: the markdown has no blocks');
    return JSON.stringify({ ...(await withMarkdown(blocks)), update: bytesToBase64(replaceBodyDiff(state, blocks)) });
  },
  canvasPlainYsweetDoc: async ({ doc, blocks }) => {
    const state = stateOf(doc);
    return JSON.stringify({ ...(await withMarkdown(blocks ?? blocksOf(state))), update: bytesToBase64(rebuildDocDiff(state, blocks)) });
  },
  // with `doc`, also the update that puts the markdown in its body; a failure loses only the update
  canvasSealedCallSummary: async inputs => {
    const summary = buildCallSummary(inputs);
    if (inputs.doc === undefined) return JSON.stringify(summary);
    try {
      return JSON.stringify({ ...summary, update: bytesToBase64(replaceBodyDiff(stateOf(inputs.doc), await parseMarkdown(summary.markdown))) });
    } catch {
      return JSON.stringify(summary);
    }
  },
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

  botMessageContent: inputs => {
    const mentions = inputs.mentions as SlackMentionTargets;
    const text = inputs.text ?? undefined;
    // attachments / blocks arrive as the JSON text the bot sent sealed.
    const attachments = parseSlackPart<SlackAttachment>(inputs.attachments);
    const content =
      inputs.style === 'apps'
        ? appsStyleContent(text, attachments, mentions)
        : slackStyleContent(
            {
              text,
              blocks: parseSlackPart<SlackBlock>(inputs.blocks),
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
  appFlowMessage: inputs => buildAppFlowMessage({ ...inputs, flow: text(inputs.flow) }),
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
            : step === 'stripReplyPrefix' ? stripReplyPrefix(value)
            : step === 'stripCitations' ? stripCitations(value)
            : step === 'markdownToHtml' ? (marked.parse(value, { async: false }) as string)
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
  subTicketsMd: ({ total, items }) => {
    const md = serializeSubTicketsMd(total, items as unknown as TicketCardSummary[]);
    if (md === null) throw new Error('subTicketsMd: no sub-tickets');
    return md;
  },
  emailTicketTitle: ({ subject }) => emailTicketTitle(subject as unknown as string),
  gmailMessageText: ({ message, part, index }) => gmailMessageText(parseGmailMessage(message as unknown as string), part, index),
  jsonMerge: ({ json, patch }) => {
    let base: Record<string, unknown> = {};
    try {
      const parsed: unknown = json === null ? null : JSON.parse(json as unknown as string);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) base = parsed as Record<string, unknown>;
    } catch {
      // not JSON: counts as {}
    }
    return JSON.stringify({ ...base, ...patch });
  },
  livekitToken: ({ operation, body, ...pair }) => JSON.stringify(livekitToken(operation, body, pair)),
  livekitWebhook: ({ token, ...pair }) => JSON.stringify({ signedBodySha256: livekitWebhook(token, pair) }),
  jsonText: ({ json, key, any }) => {
    let texts: Record<string, unknown> | null = null;
    try {
      texts = JSON.parse(json) as Record<string, unknown> | null;
    } catch (error) {
      if (!any) throw error;
    }
    const text = texts && Object.hasOwn(texts, key) ? texts[key] : undefined;
    if (typeof text === 'string') return text.trim();
    return any && text !== undefined && text !== null ? JSON.stringify(text) : '';
  },
  calendarManagedDescription: inputs => upsertManagedDescription(inputs.description as unknown as string | null, inputs.roomLink),
  sealedTranscriptDocument: inputs =>
    buildSealedTranscriptDocument(
      inputs.entries.map(entry => ({
        user: (entry.user as unknown as string | null) || 'Unknown speaker',
        text: entry.text as unknown as string,
        timestamp: entry.timestamp,
        participant_identity: entry.participant_identity,
      })),
    ),
  linkPreview: inputs => {
    const preview = linkPreviewFromHtml(inputs.html as unknown as string, inputs.url);
    return inputs.field ? (preview[inputs.field] ?? '') : (serializeLinkPreviewMd(preview) ?? '');
  },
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
      ...(preview.ticket
        ? {
            ticket: {
              ...preview.ticket,
              title: (inputs.ticketTitle as unknown as string | null) ?? '',
              description: (inputs.ticketDescription as unknown as string | null) ?? '',
            },
          }
        : {}),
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
  notificationPreview: inputs => buildNotificationPreview({ ...inputs, content: text(inputs.content) }),
  keywordMatches: inputs => JSON.stringify(buildKeywordMatches({ ...inputs, content: text(inputs.content) })),
  slackMrkdwn: ({ html }) => htmlToSlackMrkdwn(text(html)),
  replyQuote: ({ body, unreadableBody, quoted, from, dateLabel }) =>
    replyQuoteHtml({ body: (unreadableBody as unknown as string | undefined) ?? body ?? '', quoted: (quoted as unknown as string | null) ?? '', from, dateLabel }),
  telephonyCallBody: ({ previous, payload, keep }) =>
    buildTelephonyCallBody({ previous: previous as unknown as string | null, payload, keep }),
  telephonyCallSummary: ({ body }) => telephonyCallSummary(text(body)),
  ticketDescriptionReply: ({ reply, maxLength }) => {
    // As the description generator parsed its reply (parseAgentOutput, then trim and cut).
    const content = text(reply).replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '').trim();
    const json = content.match(/\{[\s\S]*\}/)?.[0] ?? content;
    let description = '';
    try {
      const parsed = JSON.parse(json) as { description?: unknown };
      if (typeof parsed.description === 'string') description = parsed.description.trim();
    } catch {
      return '';
    }
    return description.length > maxLength ? `${description.substring(0, maxLength - 3)}...` : description;
  },
  deskEmailTagContext: ({ subject, emails }) =>
    deskEmailTagContext({ subject: text(subject), emails: emails.map((e) => ({ ...e, body: text(e.body) })) }),
  textContains: ({ text: value, needles, caseSensitive, mode }) => {
    // As the automation filters and conditions matched: case-insensitive unless asked.
    const norm = (s: string) => (caseSensitive ? s : s.toLowerCase());
    const haystack = norm(text(value));
    // A number comparison holds only between two finite numbers, read as the engine reads them
    // (Number): text that is not one never matches.
    const asNumber = (s: string) => (s.trim() === '' ? NaN : Number(s));
    const compare = (needle: string, holds: (a: number, b: number) => boolean) => {
      const [a, b] = [asNumber(haystack), asNumber(needle)];
      return Number.isFinite(a) && Number.isFinite(b) && holds(a, b);
    };
    const matches = (needle: string) => {
      switch (mode) {
        case 'equals':
          return haystack === needle;
        case 'startsWith':
          return haystack.startsWith(needle);
        case 'endsWith':
          return haystack.endsWith(needle);
        case 'gt':
          return compare(needle, (a, b) => a > b);
        case 'gte':
          return compare(needle, (a, b) => a >= b);
        case 'lt':
          return compare(needle, (a, b) => a < b);
        case 'lte':
          return compare(needle, (a, b) => a <= b);
        default:
          return haystack.includes(needle);
      }
    };
    return JSON.stringify(needles.filter(needle => matches(norm(needle))));
  },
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
      // A path walks only the skeleton's own keys: `__proto__` or `constructor` would reach the prototypes every later request shares.
      if (leaf.path.some(key => key === '__proto__' || key === 'constructor' || key === 'prototype')) throw new Error('sealedJson: path not in skeleton');
      let node = root as Record<string | number, unknown> | null;
      for (const key of leaf.path.slice(0, -1)) {
        node = (node && typeof node === 'object' && Object.hasOwn(node, key) ? node[key] : null) as Record<string | number, unknown> | null;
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
    fillPriorityPrompt(
      inputs.customPrompt as unknown as string | null,
      inputs.defaultPrompt,
      (inputs.unreadableSubject as unknown as string | undefined) ?? inputs.subject ?? '',
      (inputs.unreadableBody as unknown as string | undefined) ?? inputs.body ?? '',
    ),
  proactivityText: inputs => {
    const text = stripHtmlText(inputs.content as unknown as string);
    const clipped = text.length > inputs.max ? `${text.slice(0, inputs.max)}…` : text;
    return inputs.form === 'clip' ? clipped : clipped.replace(/"{3,}/g, '"').replace(/`/g, "'");
  },
  workflowText: inputs => fillWorkflowText(inputs.template as unknown as string, inputs.values as unknown as { name: string; value: string | null }[]),
  hmacSha256Hex: inputs => hmacSha256Hex(inputs.key as unknown as string, inputs.messageBase64),
  workflowExpression: inputs => evaluateWorkflowExpression(inputs.expression, inputs.input, inputs.values as unknown as { name: string; value: string }[]),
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
  replyJsonText: inputs => {
    let value: unknown = outermostJsonObject(inputs.reply as unknown as string);
    for (const key of inputs.path) {
      const own = value !== null && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, key);
      value = own ? (value as Record<string | number, unknown>)[key] : undefined;
    }
    let text = typeof value === 'string' ? value : '';
    if (inputs.trim) text = text.trim();
    if (inputs.maxLength !== undefined && text.length > inputs.maxLength) text = `${text.slice(0, inputs.maxLength - 3)}...`;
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
  // ─── search index (the indexing orchestrator's documents) ─────────────────────────────────────
  vespaMessageText: inputs => messagePlainText(text(inputs.content)),
  vespaMessageLinks: inputs => JSON.stringify(extractLinksFromContent(text(inputs.content))),
  vespaMessageHasLinks: inputs => String(extractLinksFromContent(text(inputs.content)).length > 0),
  vespaPlainText: inputs => extractPlainTextFromHtml(text(inputs.content)),
  vespaTextChunks: inputs => JSON.stringify(chunkPlainText(extractPlainTextFromHtml(text(inputs.content)))),
  vespaTicketDescriptionClean: inputs => cleanTicketDescriptionHtml(text(inputs.content)).cleaned,
  vespaLabeledText: inputs => `${inputs.label}: ${text(inputs.value)}`,
  // ─── a Brain page's generated sections ───────────────────────────────────────────────────────
  brainGenerated: inputs => fillBrainGenerated(inputs.block, inputs.values.map((value) => text(value))),
};

/**
 * `block` with each `{{v:N}}` replaced by the N-th value as one line: `|`, `[`, `]` and line breaks become spaces
 * (a value can't break a link, a table cell or the line); a missing value becomes empty.
 */
export function fillBrainGenerated(block: string, values: readonly string[]): string {
  return block.replace(/\{\{v:(\d{1,5})\}\}/g, (_match, index: string) =>
    (values[Number(index)] ?? '').replace(/[|[\]\r\n]+/g, ' ').replace(/\s+/g, ' ').trim(),
  );
}

/**
 * Runs template `name` on `inputs` as they arrive over the wire (unreadable fields as plain
 * strings): validated against the template's declared inputs, then built. The transformer's one
 * entry point; the backend runs it too, on the values it holds, when database encryption is off.
 * Throws on an unknown template or inputs that do not match.
 */
export async function runComposeTemplate(name: string, inputs: unknown): Promise<string> {
  if (!isComposeTemplateName(name)) throw new Error(`unknown compose template "${name}"`);
  const template: ComposeTemplate = COMPOSE_TEMPLATES[name];
  const parsed = template.inputs.parse(inputs) as Record<string, unknown>;
  const raw = inputs as Record<string, unknown>;
  const plain: Record<string, unknown> = { ...parsed };
  for (const field of template.unreadableFields) plain[field] = asArrived(parsed[field], raw[field]);
  return (COMPOSE_BUILDERS[name] as (inputs: unknown) => string | Promise<string>)(plain);
}

/**
 * A parsed input with every UnreadableString in it (at any depth) replaced by the plain string
 * that arrived at the same place: parsing wraps the unreadable fields, and the builds need the
 * text. Transform never opens a value: the backend opens them at its doors (@xyne/spec
 * openForEncryptionService) before they reach this runner.
 */
function asArrived(parsed: unknown, arrived: unknown): unknown {
  if (parsed instanceof UnreadableString) {
    if (typeof arrived !== 'string') throw new Error('compose: an unreadable input did not arrive as a string');
    return arrived;
  }
  if (Array.isArray(parsed)) {
    return parsed.map((item, index) => asArrived(item, Array.isArray(arrived) ? arrived[index] : undefined));
  }
  if (parsed && typeof parsed === 'object' && Object.getPrototypeOf(parsed) === Object.prototype) {
    const from = arrived && typeof arrived === 'object' ? (arrived as Record<string, unknown>) : {};
    return Object.fromEntries(Object.entries(parsed).map(([key, item]) => [key, asArrived(item, from[key])]));
  }
  return parsed;
}
