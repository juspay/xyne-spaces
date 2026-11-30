import DOMPurify from 'isomorphic-dompurify';
import { extractPlainTextFromHtml, replaceCustomEmojiImagesWithAltText } from '@xyne/shared';

// In @xyne/shared so the encryption extractor builds notification previews the same way.
export { extractPlainTextFromHtml, replaceCustomEmojiImagesWithAltText };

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
export function sanitizeEmailBodyHtml(html: string): string {
  if (!html) return '';
  return DOMPurify.sanitize(html);
}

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

// Sanitizes message content for storage (XSS through rehype-raw on the client). In @xyne/shared so
// the encryption extractor runs the same rules on decrypted content (compose markdownContent).
import { sanitizeMessageContent } from '@xyne/shared';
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

export function cleanEmailBodyHtml(html: string): string {
  if (!html?.trim()) return html;

  const working = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');

  return sanitizeEmailBodyHtml(working);
}

export function cleanEmailBodyText(text: string): string {
  if (!text?.trim()) return text;

  const lines = text.split('\n');
  const cleanLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();

    if (
      (trimmed.startsWith('From:') &&
        i + 1 < lines.length &&
        lines[i + 1].trim().startsWith('Sent:')) ||
      /\bFrom:.*\bSent:\s/i.test(trimmed)
    ) {
      break;
    }

    if (/^On .+ wrote:/.test(trimmed)) break;
    if (/^-{5,}/.test(trimmed) || /^_{5,}/.test(trimmed)) break;
    if (trimmed.startsWith('>')) break;

    cleanLines.push(lines[i]);
  }

  return cleanLines.join('\n').trimEnd().replace(/\n+/g, '<br>');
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
