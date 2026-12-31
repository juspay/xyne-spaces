import { MENTION_USER_SCHEME } from '@/src/components/conversation-composer/utils/mentionSchemes';

import { decodeBasicEntities, stripHtmlTags } from './htmlText';

function parseSpanAttrs(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const pairRegex = /(\w+(?:-\w+)*)\s*=\s*["']([^"']*)["']/g;
  let match: RegExpExecArray | null;
  while ((match = pairRegex.exec(attrStr)) !== null) {
    attrs[match[1] ?? ''] = match[2] ?? '';
  }
  return attrs;
}

function spanInnerToPlainText(inner: string): string {
  return decodeBasicEntities(stripHtmlTags(inner)).trim();
}

function escapeMarkdownLinkLabel(s: string): string {
  return s.replace(/[\\[\]]/g, '\\$&').replace(/`/g, '');
}

function withMentionPrefix(label: string, prefix: '@' | '#'): string {
  const trimmed = label.trim();
  if (!trimmed) return prefix;
  return trimmed.startsWith(prefix) ? trimmed : `${prefix}${trimmed}`;
}

function pickLongerName(attrName: string, innerName: string): string {
  const a = attrName.trim();
  const i = innerName.trim();
  if (!a) return i;
  if (!i) return a;
  return a.length >= i.length ? a : i;
}

export function formatMentionMarkdownLink(label: string, url: string): string {
  return `[${escapeMarkdownLinkLabel(label)}](${url})`;
}

/** An escaped character, or a bracket: with the mention link it closes, if it closes one. */
const ESCAPE_OR_BRACKET =
  /\\[\s\S]|\[|\](?:\([\s>]*<?(\\?x\\?y\\?n\\?e\\?:\\?\/\\?\/(?:\\[\s\S]|[^)\s>\\])*)[^)]*\))?/g;

/** `[name]: xyne://…` on its own line, which `[label][name]` anywhere in the text links to. */
const MENTION_DEFINITION = /\](?=:[\s>]*<?\\?x\\?y\\?n\\?e\\?:)/g;

/**
 * Replaces each `[label](xyne://…)`. Any other way to write a mention link is broken up, so that
 * its label can't pass for a mention.
 */
export function replaceMentionLinks(
  markdown: string,
  replace: (link: string, label: string, url: string) => string,
): string {
  const text = markdown.replace(MENTION_DEFINITION, '] ');
  // No link can end after the last ")"; searching there is slow for a run of "[a](".
  const end = text.lastIndexOf(')') + 1;
  const parts: string[] = [];
  const openBrackets: number[] = [];
  let cursor = 0;
  for (const match of text.slice(0, end).matchAll(ESCAPE_OR_BRACKET)) {
    const [token, target] = match;
    parts.push(text.slice(cursor, match.index));
    cursor = match.index + token.length;
    if (token === '[') openBrackets.push(parts.length);
    parts.push(token);
    if (!token.startsWith(']')) continue;

    const start = openBrackets.pop();
    if (!target) continue;
    if (start === undefined) {
      parts[parts.length - 1] = `] ${token.slice(1)}`;
      continue;
    }
    const link = parts.splice(start).join('');
    const label = link.slice(1, -token.length);
    parts.push(replace(link, label, target.replace(/\\([\s\S])/g, '$1')));
    // A link can't hold another one, so the brackets around this one are text.
    openBrackets.length = 0;
  }
  return parts.join('') + text.slice(cursor);
}

export const decodeMentionId = (encodedId: string): string => {
  try {
    return decodeURIComponent(encodedId);
  } catch {
    return encodedId;
  }
};

/** Turns every mention into plain text. */
export const mentionLinksToLabels = (markdown: string): string =>
  replaceMentionLinks(markdown, (_link, label) => label);

/**
 * Labels each user mention with that person's own name: the label in the message is whatever the
 * sender typed. It stays a mention while the name is not known yet (`undefined`), and becomes plain
 * text when there is no such person (`null`).
 */
export const labelUserMentions = (
  markdown: string,
  nameOf: (userId: string) => string | null | undefined,
): string =>
  replaceMentionLinks(markdown, (link, label, url) => {
    if (!url.startsWith(MENTION_USER_SCHEME)) return link;
    const name = nameOf(decodeMentionId(url.slice(MENTION_USER_SCHEME.length)));
    if (name === null) return label;
    return name ? formatMentionMarkdownLink(withMentionPrefix(name, '@'), url) : link;
  });

/** Next token is a xyne mention / broadcast markdown link. */
const NEXT_MENTION_LINK = '(?=\\[[^[\\]]*\\]\\(xyne:\\/\\/)';

/**
 * EnrichedMarkdownText draws adjacent `[mention](xyne://…)` links flush (no span padding).
 * Insert a space when stored HTML had back-to-back mention spans with no text node between.
 */
export function ensureSpacesBetweenMentionLinks(markdown: string): string {
  if (!markdown) return markdown;
  return markdown
    .replace(new RegExp(`\\)${NEXT_MENTION_LINK}`, 'g'), ') ')
    .replace(new RegExp(`,${NEXT_MENTION_LINK}`, 'g'), ', ');
}

/** Opening tag for dashboard or native-enriched mention elements. */
const MENTION_OPEN_TAG =
  '<(?:span|mention)\\b[^>]*\\b(?:data-mention(?:\\s*=|-)|data-channel-mention(?:\\s*=|-))';

/**
 * Persist visible gaps between consecutive mentions. Runs after normalizeMessageHtmlForSend,
 * which keeps at most a plain space between inline tags; store a visible `&nbsp;` instead.
 * `&nbsp;` survives sanitization and renders on web; native bubbles also read it via htmlToMD.
 */
export function ensureSpacesBetweenMentionSpans(html: string): string {
  if (!html) return html;
  return html
    .replace(new RegExp(`<\\/mention>\\s*(?=${MENTION_OPEN_TAG})`, 'gi'), '</mention>&nbsp;')
    .replace(new RegExp(`<\\/span>\\s*(?=${MENTION_OPEN_TAG})`, 'gi'), '</span>&nbsp;');
}

export function userMentionLabelFromSpan(attrs: string, inner: string): string {
  const parsed = parseSpanAttrs(attrs);
  const fromAttr = decodeBasicEntities(parsed['data-username'] ?? '');
  const fromInner = spanInnerToPlainText(inner).replace(/^@/, '');
  return withMentionPrefix(pickLongerName(fromAttr, fromInner), '@');
}

export function channelMentionLabelFromSpan(attrs: string, inner: string): string {
  const parsed = parseSpanAttrs(attrs);
  const fromAttr = decodeBasicEntities(parsed['data-channel-name'] ?? '');
  const fromInner = spanInnerToPlainText(inner).replace(/^#/, '');
  return withMentionPrefix(pickLongerName(fromAttr, fromInner), '#');
}

export function groupMentionLabelFromSpan(attrs: string, inner: string): string {
  const parsed = parseSpanAttrs(attrs);
  const alias = decodeBasicEntities(parsed['data-group-alias'] ?? '');
  const name = decodeBasicEntities(parsed['data-group-name'] ?? '');
  const fromAttr = alias || name;
  const fromInner = spanInnerToPlainText(inner).replace(/^@/, '');
  return withMentionPrefix(pickLongerName(fromAttr, fromInner), '@');
}
