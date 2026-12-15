// Helpers for mail threads (replies to an email whose subject and body are sealed). One copy, used by
// compose (the `stripReplyPrefix` mail text step, the `emailOwnText` joinText step), the `imgCids`
// extractor and the backend (plain text).

/** A subject without its leading "Re:" prefixes (any case, repeated): what a reply's "Re: " goes in front of. */
export function stripReplyPrefix(subject: string): string {
  return subject.replace(/^(re:\s*)+/i, '');
}

/** Every `cid:<value>` an `<img>` tag of the HTML points at (inline images of a mail), in order, deduplicated. */
export function imgCidRefs(html: string): string[] {
  const cids = new Set<string>();
  const imgRe = /<img\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = imgRe.exec(html)) !== null) {
    const srcMatch = /src=["']cid:([^"'\s>]+)["']/i.exec(match[0]);
    if (srcMatch?.[1]) cids.add(srcMatch[1].trim());
  }
  return [...cids];
}

/**
 * An email body's own text, for a model (desk-email tags): HTML stripped, the quoted earlier emails
 * (blockquotes, "On … wrote:" lines) and corporate disclaimers removed. Moved from the backend's
 * desk-email context builder (`emailOwnText` joinText step).
 */
export function emailOwnText(html: string): string {
  // Remove Gmail attribution lines ("On Tue, Jun 23... wrote:") before blockquotes
  let text = html.replace(/<div[^>]*class="[^"]*gmail_attr[^"]*"[^>]*>[\s\S]*?<\/div>/gi, '');
  // Remove blockquote blocks (quoted previous emails in replies)
  text = text.replace(/<blockquote[\s\S]*?<\/blockquote>/gi, '');
  // Convert block-level closing tags to newlines before stripping
  text = text.replace(/<\/?(br|p|div|tr)[^>]*>/gi, '\n');
  // Strip all remaining HTML tags
  text = text.replace(/<[^>]+>/g, '');
  // Fallback: remove "On <date> <person> wrote:" lines from non-Gmail clients (Outlook, Apple Mail, etc.)
  text = text.replace(/On .+ wrote:\s*$/gm, '');
  // Decode common HTML entities
  text = text
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"');
  // Remove corporate email disclaimers (legal footers from various email clients/companies)
  const disclaimerPatterns = [
    /The information contained in this electronic mail[\s\S]*?$/i,
    /This e-?mail (and any attachments?)?[\s\S]*?confidential[\s\S]*?$/i,
    /This message (and any attachments?)?[\s\S]*?intended for[\s\S]*?$/i,
    /DISCLAIMER:[\s\S]*?$/i,
    /CONFIDENTIALITY NOTICE:[\s\S]*?$/i,
    /WARNING:[\s\S]*?virus[\s\S]*?$/i,
  ];
  for (const pattern of disclaimerPatterns) {
    text = text.replace(pattern, '');
  }
  // Collapse excessive blank lines
  return text.replace(/\n{3,}/g, '\n\n').trim();
}
