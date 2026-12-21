import { convert } from 'html-to-text';
import { flowMessageSearchText } from '../utils/flowText.js';

/*
 * A message's searchable text, as the backend's Vespa mapper builds it (mapMessage). Copied from
 * apps/backend/src/utils/contentUtils.ts (extractPlainTextFromHtml and its emoji helper) so it can
 * run in the transformer next to the plaintext; keep the copies in step until the backend uses these.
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
