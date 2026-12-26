import DOMPurify from 'isomorphic-dompurify';

/**
 * Sanitizes message content for storage, preventing XSS when rendering markdown with rehype-raw
 * on the client. Moved from the backend's contentUtils (which re-exports it) so the encryption
 * extractor can run it on decrypted content (compose template markdownContent).
 */
export function sanitizeMessageContent(content: string): string {
  return sanitizeWithout(['srcdoc'], content);
}

/** A tag as DOMPurify writes it, with its attributes. */
const TAG_WITH_ATTRIBUTES = /<[a-z][^\s>"]*(?:\s+[^\s=">]+="[^"]*")+/gi;

/**
 * The same for a message written in markdown: it is text, so it carries no Flow card. The attribute's
 * name inside another attribute's value is written with an entity, since some readers search the text.
 */
export function sanitizeMarkdownContent(content: string): string {
  const clean = sanitizeWithout(['srcdoc', 'data-flow-json'], content);
  if (!clean.toLowerCase().includes('data-flow-json')) return clean;
  return clean.replace(TAG_WITH_ATTRIBUTES, tag => tag.replace(/(data-flow)-(json)/gi, '$1&#45;$2'));
}

/** Markdown stored as it was written, except that a text naming a Flow card is sanitized. */
export function markdownWithoutCards(content: string): string {
  return content.toLowerCase().includes('data-flow-json') ? sanitizeMarkdownContent(content) : content;
}

function sanitizeWithout(attributes: string[], content: string): string {
  if (!content) return content;

  return DOMPurify.sanitize(content, {
    USE_PROFILES: { html: true },

    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'input', 'textarea', 'style', 'link', 'meta', 'base'],

    // DOMPurify already strips ALL event-handler attributes by default; we only
    // need to additionally block (iframe payload carrier).
    FORBID_ATTR: attributes,

    ADD_ATTR: ['target', 'rel'],

    // Allow only https/mailto schemes + relative URLs; rejects javascript:/data:/vbscript:.
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
  });
}
