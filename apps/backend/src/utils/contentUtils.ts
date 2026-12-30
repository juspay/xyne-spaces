import { convert } from 'html-to-text';
import DOMPurify from 'isomorphic-dompurify';
import { flowFallbackLabel } from '@xyne/shared';
import type { FlowDefinition } from '@xyne/shared';
import { logger } from '@/utils/logger';
// Desk email bodies: moved to @xyne/transform (utils/deskEmail.ts), where the Gmail reader cleans a sealed
// message's body (compose gmailMessageText); re-exported so the plaintext callers (Outlook) keep this import.
export { cleanEmailBodyHtml, cleanEmailBodyText, sanitizeEmailBodyHtml } from '@xyne/transform';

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

/**
 * Sanitize text to prevent XSS by stripping all HTML tags
 * Uses DOMPurify with no allowed tags for maximum security
 * Use this for user-generated content that should be plain text
 */
export function sanitizeHtml(text: string): string {
  if (!text) return '';
  return DOMPurify.sanitize(text, { ALLOWED_TAGS: [] });
}

// Strips scripts/handlers/unsafe URLs while keeping formatting tags.

// IDs like appId (Apps.id / cuid) are alphanumeric only. Reject anything else
export function isAlphanumericId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9]+$/.test(value);
}

// HTML-encode a value before interpolating it into a double-quoted HTML attribute.
export function encodeHtmlAttr(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** A card as message HTML; `appId` names the app its buttons go to. */
export function flowMessageContent(flow: FlowDefinition, appId?: string): string {
  const json = JSON.stringify(flow).replace(/&/g, '\\u0026').replace(/"/g, '&quot;');
  const app = appId ? ` data-flow-appid="${encodeHtmlAttr(appId)}" data-flow-id="${encodeHtmlAttr(flow.screenId)}"` : '';
  return `<div data-flow-json="${json}"${app}>${encodeHtmlAttr(flowFallbackLabel(flow))}</div>`;
}

// Sanitizes message content for storage (XSS through rehype-raw on the client). In @xyne/shared so
// the encryption extractor runs the same rules on decrypted content (compose markdownContent).
import { sanitizeMessageContent } from '@xyne/transform';
export { sanitizeMessageContent };

const SCRIPT_CAPABLE_TAGS = new Set([
  'script',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'form',
  'input',
  'textarea',
  'style',
  'link',
  'meta',
  'base',
  'svg',
  'math',
  'template',
  'noscript',
  'noembed',
  'noframes',
  'xmp',
  'plaintext',
]);

const SCRIPT_URI = /^(?:javascript|vbscript|data):/i;

interface RemovedNode {
  nodeType: number;
  nodeName: string;
  attributes?: ArrayLike<{ name: string; value: string }>;
}

const isScriptCapableAttribute = ({ name, value }: { name: string; value: string }): boolean =>
  name.toLowerCase().startsWith('on') ||
  name.toLowerCase() === 'srcdoc' ||
  value.includes('<') ||
  // Browsers ignore whitespace and control characters inside a URL scheme ("java\tscript:").
  SCRIPT_URI.test(Array.from(value).filter(ch => ch.charCodeAt(0) > 0x20).join(''));

// A removed node is harmless only when it is an ordinary element (our custom tags such as
// <ticket>, <call>, <hi> or forwarded-message XML) carrying no script-capable attribute.
// Every removed attribute, comment and script-capable tag counts as dangerous.
const isDangerousRemoval = (entry: (typeof DOMPurify.removed)[number]): boolean => {
  if ('attribute' in entry) return true;
  const node = entry.element as unknown as RemovedNode;
  if (node.nodeType !== 1) return true;
  if (SCRIPT_CAPABLE_TAGS.has(node.nodeName.toLowerCase())) return true;
  return Array.from(node.attributes ?? []).some(isScriptCapableAttribute);
};

// Cleans message HTML only when it carries script-capable markup. A full DOMPurify pass on
// ordinary content would drop our custom tags, break forwarded-message XML and re-escape a
// literal "<" in text, so content DOMPurify finds nothing dangerous in is stored untouched.
export function stripDangerousMessageMarkup(content: string): string {
  if (!content) return content;
  const sanitized = sanitizeMessageContent(content);
  return DOMPurify.removed.some(isDangerousRemoval) ? sanitized : content;
}



/**
 * Converts HTML content to plain text for search indexing
 * Preserves code structure while making it searchable
 */
export function extractPlainTextFromHtml(htmlContent: string): string {
  if (!htmlContent || htmlContent.trim() === '') {
    return '';
  }
  try {
    const plainText = convert(replaceCustomEmojiImagesWithAltText(htmlContent), {
      wordwrap: false,
      selectors: [
        // Preserve code blocks with some formatting
        { 
          selector: 'pre', 
          format: 'block',
          options: { 
            leadingLineBreaks: 1, 
            trailingLineBreaks: 1 
          } 
        },
        // Preserve inline code
        { 
          selector: 'code', 
          format: 'inline',
          options: { 
            leadingLineBreaks: 0, 
            trailingLineBreaks: 0 
          } 
        },
        // Handle paragraphs
        { 
          selector: 'p', 
          format: 'block',
          options: { 
            leadingLineBreaks: 1, 
            trailingLineBreaks: 1 
          } 
        },
        // Handle line breaks
        { 
          selector: 'br', 
          format: 'lineBreak' 
        },
        // Handle headings
        { 
          selector: 'h1', 
          format: 'block',
          options: { 
            leadingLineBreaks: 1, 
            trailingLineBreaks: 1 
          } 
        },
        { 
          selector: 'h2', 
          format: 'block',
          options: { 
            leadingLineBreaks: 1, 
            trailingLineBreaks: 1 
          } 
        },
        { 
          selector: 'h3', 
          format: 'block',
          options: { 
            leadingLineBreaks: 1, 
            trailingLineBreaks: 1 
          } 
        },
        { 
          selector: 'h4', 
          format: 'block',
          options: { 
            leadingLineBreaks: 1, 
            trailingLineBreaks: 1 
          } 
        },
        { 
          selector: 'h5', 
          format: 'block',
          options: { 
            leadingLineBreaks: 1, 
            trailingLineBreaks: 1 
          } 
        },
        { 
          selector: 'h6', 
          format: 'block',
          options: { 
            leadingLineBreaks: 1, 
            trailingLineBreaks: 1 
          } 
        },
        // Handle lists - split into individual selectors
        { 
          selector: 'ul', 
          format: 'block',
          options: { 
            leadingLineBreaks: 1, 
            trailingLineBreaks: 1 
          } 
        },
        { 
          selector: 'ol', 
          format: 'block',
          options: { 
            leadingLineBreaks: 1, 
            trailingLineBreaks: 1 
          } 
        },
        { 
          selector: 'li', 
          format: 'block',
          options: { 
            leadingLineBreaks: 0, 
            trailingLineBreaks: 0 
          } 
        },
        // Handle blockquotes
        { 
          selector: 'blockquote', 
          format: 'block',
          options: { 
            leadingLineBreaks: 1, 
            trailingLineBreaks: 1 
          } 
        }
      ],
      // Preserve whitespace in code elements
      preserveNewlines: true,
      // Don't format links as [text](url) to keep clean
      formatters: {
        'anchor': (elem, walk, builder) => {
          const text = walk(elem.children, builder);
          return text; // Just return the text, ignore the href
        }
      }
    });

    // Clean up excessive whitespace while preserving meaningful breaks
    return plainText
      .replace(/(\r\n|\n|\r){3,}/g, '\n\n') // Replace 3+ newlines with 2
      .replace(/[ \t]+/g, ' ') // Replace multiple spaces/tabs with single space
      .trim(); // Trim start/end whitespace

  } catch (error) {
    logger.error('Error converting HTML to plain text:', error);
    // Fallback: strip HTML tags manually
    return htmlContent
      .replace(/<[^>]+>/g, ' ') // Remove HTML tags
      .replace(/\s+/g, ' ') // Replace multiple whitespace with single space
      .trim();
  }
}

/**
 * Validates that plain text content is reasonable
 */
export function validatePlainTextContent(content: string): boolean {
  // Check if content is not just whitespace
  if (!content || content.trim() === '') {
    return false;
  }

  // Check if content is not excessively long
  if (content.length > 50000) { // 50k character limit
    return false;
  }

  return true;
}

/**
 * Generates plain text content for a message
 * Handles edge cases and validation
 */
export function generatePlainTextContent(htmlContent: string): string {
  const plainText = extractPlainTextFromHtml(htmlContent);
  
  // If extraction failed or resulted in empty content, try fallback
  if (!validatePlainTextContent(plainText)) {
    // Fallback for edge cases
    if (htmlContent && htmlContent.trim() !== '') {
      const fallback = htmlContent
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      
      if (validatePlainTextContent(fallback)) {
        return fallback;
      }
    }
    
    // Return empty string if all fails
    return '';
  }
  
  return plainText;
}

/** Split plain text into chunks of at most `maxLen` characters on word boundaries (the Vespa `chunks` of a ticket or mail). */
export const chunkPlainText = (text: string, maxLen = 1500): string[] => {
  const words = text.split(/\s+/).filter(Boolean);
  const chunks: string[] = [];
  let current = '';
  for (const word of words) {
    if (current.length + word.length + 1 > maxLen && current.length > 0) {
      chunks.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) chunks.push(current);
  return chunks.length > 0 ? chunks : [''];
};
