import { convert } from 'html-to-text';
import { decodeFlowJsonAttribute, flowCardLabel, flowFallbackLabel } from '../utils/flowCardLabel.js';

/*
 * A message's searchable text, as the backend's Vespa mapper builds it (mapMessage). Copied from
 * apps/backend/src/utils/contentUtils.ts (extractPlainTextFromHtml and its emoji helper) and
 * apps/backend/src/utils/flowJson.ts (flowMessageSearchText and its helpers) so it can run in the
 * transformer next to the plaintext; keep the copies in step until the backend uses these.
 */

/** The text Vespa indexes for a message: a FlowJSON message's label and text, else the HTML as plain text. */
export function messagePlainText(content: string | null | undefined): string {
  return flowMessageSearchText(content || '') || extractPlainTextFromHtml(content || '') || '';
}

const CUSTOM_EMOJI_IMG_REGEX = /<img\b(?=[^>]*\bdata-emoji-id=["'][^"']+["'])([^>]*)>/gi;

function getHtmlAttribute(attrs: string, name: string): string | null {
  const match = attrs.match(new RegExp(`\\b${name}=["']([^"']*)["']`, 'i'));
  return match?.[1] ?? null;
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(parseInt(code, 10)));
}

function replaceCustomEmojiImagesWithAltText(htmlContent: string): string {
  return htmlContent.replace(CUSTOM_EMOJI_IMG_REGEX, (_full, attrs: string) => {
    const alt = getHtmlAttribute(attrs, 'alt');
    if (alt) {
      return ` ${decodeHtmlEntities(alt)} `;
    }

    const title = getHtmlAttribute(attrs, 'title');
    return title ? ` :${decodeHtmlEntities(title)}: ` : ' ';
  });
}

const BLOCK = { format: 'block', options: { leadingLineBreaks: 1, trailingLineBreaks: 1 } } as const;

/** HTML -> plain text for search: keeps code and block structure, drops link targets. */
export function extractPlainTextFromHtml(htmlContent: string): string {
  if (!htmlContent || htmlContent.trim() === '') {
    return '';
  }
  try {
    const plainText = convert(replaceCustomEmojiImagesWithAltText(htmlContent), {
      wordwrap: false,
      selectors: [
        { selector: 'pre', ...BLOCK },
        { selector: 'code', format: 'inline', options: { leadingLineBreaks: 0, trailingLineBreaks: 0 } },
        { selector: 'p', ...BLOCK },
        { selector: 'br', format: 'lineBreak' },
        { selector: 'h1', ...BLOCK },
        { selector: 'h2', ...BLOCK },
        { selector: 'h3', ...BLOCK },
        { selector: 'h4', ...BLOCK },
        { selector: 'h5', ...BLOCK },
        { selector: 'h6', ...BLOCK },
        { selector: 'ul', ...BLOCK },
        { selector: 'ol', ...BLOCK },
        { selector: 'li', format: 'block', options: { leadingLineBreaks: 0, trailingLineBreaks: 0 } },
        { selector: 'blockquote', ...BLOCK },
      ],
      preserveNewlines: true,
      formatters: {
        anchor: (elem, walk, builder) => {
          walk(elem.children, builder);
        },
      },
    });

    return plainText
      .replace(/(\r\n|\n|\r){3,}/g, '\n\n')
      .replace(/[ \t]+/g, ' ')
      .trim();
  } catch {
    return htmlContent
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
}

/** Collect text `content` props from a FlowJSON tree. '' for non-flow content. */
function extractTextFromFlowJson(content: string): string {
  const attrMatch = content.match(/data-flow-json="([^"]+)"/);
  if (!attrMatch) return '';
  try {
    const json = attrMatch[1]!
      .replace(/&quot;/g, '"')
      .replace(/&#10;/g, '\n')
      .replace(/&#13;/g, '\r')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
    const flow = JSON.parse(json) as { components?: unknown[] };

    const texts: string[] = [];

    function walk(components: unknown[]): void {
      for (const comp of components) {
        if (!comp || typeof comp !== 'object') continue;
        const c = comp as Record<string, unknown>;
        if (c['props'] && typeof c['props'] === 'object') {
          const p = c['props'] as Record<string, unknown>;
          if (typeof p['content'] === 'string' && p['content'].trim()) {
            texts.push(p['content'].trim());
          }
        }
        if (Array.isArray(c['children'])) {
          walk(c['children'] as unknown[]);
        }
      }
    }

    if (Array.isArray(flow.components)) {
      walk(flow.components);
    }
    return texts.join(' ').replace(/\s+/g, ' ').trim();
  } catch {
    return '';
  }
}

/** Strip Flow mrkdwn tokens without exposing internal entity identifiers. */
function cleanNotificationText(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/<userid:[^>]+>/g, '')
    .replace(/<channelid:[^>]+>/g, '#channel')
    .replace(/<broadcast:channel>/gi, '@channel ')
    .replace(/<broadcast:here>/gi, '@here ')
    .replace(/<broadcast:([^>]+)>/gi, '@$1')
    .replace(/<([^|>]+)\|([^>]+)>/g, '$2')
    .replace(/<(https?:[^>]+)>/g, '$1')
    .replace(/\s+/g, ' ').trim();
}

/** A FlowJSON message's label and text for search; null for non-flow content. */
export function flowMessageSearchText(content: string): string | null {
  if (!content.includes('data-flow-json')) return null;
  const flow = decodeFlowJsonAttribute(content);
  const label = flow ? flowCardLabel(flow) : null;
  const body = cleanNotificationText(extractTextFromFlowJson(content));
  return [label, body].filter(Boolean).join(' — ') || flowFallbackLabel(flow);
}
