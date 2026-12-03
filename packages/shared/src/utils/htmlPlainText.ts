import { convert } from 'html-to-text';

// Message HTML as plain text. In @xyne/shared so the encryption extractor builds notification
// previews the same way the backend does (compose notificationPreview).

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

export function replaceCustomEmojiImagesWithAltText(htmlContent: string): string {
  return htmlContent.replace(CUSTOM_EMOJI_IMG_REGEX, (_full, attrs: string) => {
    const alt = getHtmlAttribute(attrs, 'alt');
    if (alt) {
      return ` ${decodeHtmlEntities(alt)} `;
    }
    const title = getHtmlAttribute(attrs, 'title');
    return title ? ` :${decodeHtmlEntities(title)}: ` : ' ';
  });
}

const block = (selector: string, lines: number) => ({
  selector,
  format: 'block',
  options: { leadingLineBreaks: lines, trailingLineBreaks: lines },
});

export function extractPlainTextFromHtml(htmlContent: string): string {
  if (!htmlContent || htmlContent.trim() === '') {
    return '';
  }
  try {
    const plainText = convert(replaceCustomEmojiImagesWithAltText(htmlContent), {
      wordwrap: false,
      selectors: [
        block('pre', 1),
        { selector: 'code', format: 'inline', options: { leadingLineBreaks: 0, trailingLineBreaks: 0 } },
        block('p', 1),
        { selector: 'br', format: 'lineBreak' },
        block('h1', 1),
        block('h2', 1),
        block('h3', 1),
        block('h4', 1),
        block('h5', 1),
        block('h6', 1),
        block('ul', 1),
        block('ol', 1),
        block('li', 0),
        block('blockquote', 1),
      ],
      preserveNewlines: true,
      // Links as their text only, no [text](url)
      formatters: {
        anchor: (elem, walk, builder) => {
          walk(elem.children, builder);
        },
      },
    });

    // Excess whitespace removed, meaningful breaks kept
    return plainText
      .replace(/(\r\n|\n|\r){3,}/g, '\n\n')
      .replace(/[ \t]+/g, ' ')
      .trim();
  } catch {
    // Fallback: strip tags
    return htmlContent
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
}
