// Helpers the compose builds (src/compose.ts) use.
import { outermostJsonObject } from '../extract.js';
import { flowFallbackLabel } from './flowCardLabel.js';
import { validateFlowDefinition } from './flowSchema.js';
import { SlackBlockKitParser } from './slack/blockKitParser.js';
import { type SlackAttachment, type SlackBlock } from './slack/blockKitTypes.js';
import { buildFlowFromBlockKit } from './slack/flow.js';
import { applySlackHandleMentions, applySlackMentions, type SlackMentionTargets } from './slack/mentions.js';
import { applyCustomEmojis, type CustomEmojiRef } from './customEmoji.js';
import { stripHtmlText } from './llmPromptText.js';
import { mailTextSchema } from '@xyne/spec';
import { stripReplyPrefix } from './deskEmail.js';
import { textWithoutCards } from './sanitize.js';
import { z } from 'zod';

export function encodeHtmlAttr(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** `value` with `replacements` applied to its JSON (stringified blocks / attachments); unchanged when empty. */
export function mapJson<T>(value: T[] | undefined, apply: (json: string) => string): T[] | undefined {
  return value?.length ? (JSON.parse(apply(JSON.stringify(value))) as T[]) : undefined;
}

/** The native Xyne Apps chat API's HTML (chat/postMessage, updateMessage, postEphemeral): ChatController's processMessageContent. A card is sent as `flow`, so this is text without one. */
export function appsStyleContent(text: string | undefined, attachments: SlackAttachment[] | undefined, mentions: SlackMentionTargets): string {
  return textWithoutCards(
    new SlackBlockKitParser().parse({
      text: text ? applySlackMentions(text, mentions, false) : undefined,
      attachments: mapJson(attachments, json => applySlackMentions(json, mentions, true)),
    }),
  );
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
export function slackStyleContent(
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
    return textWithoutCards(
      new SlackBlockKitParser().parse({
        text: text ? applySlackMentions(text, mentions, false) : undefined,
        blocks: mapJson(blocks, json => applySlackMentions(json, mentions, true)),
        attachments: mapJson(attachments, json => applySlackMentions(json, mentions, true)),
      }),
    );
  }

  // mrkdwn:false disables formatting but Slack still resolves mention tokens
  if (!text) return '';
  const mentioned = applySlackMentions(text, mentions, false);
  return textWithoutCards(inputs.mrkdwn === true ? new SlackBlockKitParser().parse({ text: mentioned }) : mentioned);
}

/**
 * What conversationService does to a message's content before storing it, for content it can
 * no longer read: trimmed, then custom emoji shortcodes as inline images (`emojis`, looked up
 * by the backend for the `emojiShortcodes` facts). Not for a flow card, as there.
 */
export function asStored(content: string, emojis: readonly CustomEmojiRef[]): string {
  const trimmed = content.trim();
  return trimmed.includes('data-flow-json') ? trimmed : applyCustomEmojis(trimmed, emojis);
}

/**
 * HTML to plain text, as the backend did for desk tickets and previews: block ends and line breaks
 * become spaces, tags go, the common entities are decoded, whitespace is collapsed and trimmed.
 */
export const stripJoinedHtmlText = (text: string) => {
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

export const escapeHtmlText = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export type TextStep = 'trim' | 'stripHtml';

export const applySteps = (text: string, steps: readonly TextStep[] | undefined, maxLength: number | undefined): string => {
  let value = text;
  for (const step of steps ?? []) value = step === 'trim' ? value.trim() : stripHtmlText(value);
  return maxLength !== undefined ? value.slice(0, maxLength) : value;
};

/**
 * A JSON text (an LLM's user message, a classifier's state) holding sealed values: `skeleton`
 * is the plain JSON with null where each sealed value goes, `sealed` places each value (after
 * its steps) at its path; a value made of several parts (a message's text and its attachment
 * names) is `parts`, joined, then cut to `maxLength`. Printed with `indent` spaces, as
 * JSON.stringify(input, null, indent) did.
 */
/** A control character stripControl removes: U+0000–U+0008, U+000B, U+000C, U+000E–U+001F, U+007F. */
export const isStrippedControl = (code: number): boolean =>
  (code <= 0x08) || code === 0x0b || code === 0x0c || (code >= 0x0e && code <= 0x1f) || code === 0x7f;

/** Radar's thread card headline (radarFeedService threadPreviewOf): this many characters. */
export const RADAR_THREAD_PREVIEW_CHARS = 200;

/** Tags the rich editor writes (radarFeedService EDITOR_HTML). */
export const RADAR_EDITOR_HTML = /<\/?(p|div|span|br|ul|ol|li|a|strong|b|em|i|u|s|code|pre|blockquote|h[1-6]|img)\b[^>]*>/i;

/**
 * A recap's stored JSON (`{ points: [{ text, …ids, citationIndex }], messageCount }`) built from the
 * summariser's reply, next to its plaintext: the reply is never read by the backend. Parses it as
 * the summariser did (a `points` list, or the legacy newline-separated `keypoints`; leading bullets
 * stripped; each point's citation `citations[n]`, 1 when missing) and resolves each citation with
 * `targets` (message number → ids). A reply with no JSON object fails, as the parse did.
 */
/**
 * A summariser reply's points, as the summariser parsed it: the `points` array, else the
 * `keypoints` text one per line; each with its leading bullet stripped and the message number its
 * citation names (1 when it names none). Throws when the reply holds no JSON object.
 */
export function summaryReplyPoints(reply: string, template: string): { summary: unknown; points: { text: string; citationIndex: number }[] } {
  const parsed = outermostJsonObject(reply);
  if (!parsed) throw new Error(`${template}: the reply holds no JSON object`);
  const rawPoints: string[] =
    Array.isArray(parsed.points) && parsed.points.length > 0
      ? (parsed.points as unknown[]).filter((p): p is string => typeof p === 'string')
      : typeof parsed.keypoints === 'string'
        ? parsed.keypoints.split('\n').map((p) => p.trim()).filter((p) => p.length > 0)
        : [];
  const citations = (parsed.citations && typeof parsed.citations === 'object' ? parsed.citations : {}) as Record<string, unknown>;
  const points = rawPoints.map((rawPoint, index) => {
    const raw = citations[String(index + 1)];
    const citationIndex = typeof raw === 'number' ? raw : typeof raw === 'string' ? parseInt(raw, 10) : 1;
    return { text: rawPoint.replace(/^[•\-*]\s*/, '').trim(), citationIndex };
  });
  return { summary: parsed.summary, points };
}

/** An unreadable input as `build` gets it: the plain string. */
export const text = (value: unknown) => value as string;

/** The escaping callInvitationEmailService used for its change lines. */
export const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The stem a file name is built from (recordingEmailController's filenameStem, without its fallback). */
export const filenameStem = (value: string) =>
  value
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/\.+$/g, '')
    .trim();

/** A mail text's parts joined (the sealed ones already opened by the template runner). */
export function joinMailText(parts: z.input<typeof mailTextSchema>): string {
  return parts
    .map((part) => {
      if (typeof part === 'string') return part;
      let value = (part.sealed as unknown as string | null) ?? '';
      for (const step of part.steps ?? []) {
        value =
          step === 'trim' ? value.trim()
          : step === 'escapeHtml' ? escapeHtml(value)
          : step === 'stripReplyPrefix' ? stripReplyPrefix(value)
          : filenameStem(value);
      }
      return value === '' && part.fallback !== undefined ? part.fallback : value;
    })
    .join('');
}
