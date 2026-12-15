import { derive, type UnreadableString } from '@xyne/spec';
import { imgCidRefs, stripReplyPrefix } from '@xyne/transform';
import { readRowFacts } from '@/database/readFacts';
import type { MailText } from '@/services/email/sealedMail';

const HAS_EXISTING_QUOTE_MARKERS: RegExp[] = [
  /<div[^>]*\bclass=["']?[^"'>]*\bgmail_quote\b/i,
  /<blockquote[^>]*\bclass=["']?[^"'>]*\bgmail_quote\b/i,
  /<div[^>]*\bid=["']?appendonsend["']?/i, // Outlook web
  /<div[^>]*\bid=["']?divRplyFwdMsg["']?/i, // Outlook desktop
  /<p[^>]*>\s*<b>\s*From:\s*<\/b>/i, // Outlook plain
  /<div[^>]*\bclass=["']?[^"'>]*\byahoo_quoted\b/i,
  /<blockquote[^>]*\btype=["']?cite["']?/i, // Apple Mail / Mozilla
  /<div[^>]*\bclass=["']?[^"'>]*\bmoz-cite-prefix\b/i,
];

const hasExistingQuote = (body: string): boolean =>
  HAS_EXISTING_QUOTE_MARKERS.some(re => re.test(body));

const escapeHtml = (raw: string): string =>
  raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

interface PrevEmail {
  from: string;
  /** The quoted email's body: sealed (Email.body), quoted as it is where the mail is built. */
  body: string | UnreadableString;
  createdAt: Date | number;
}

/** What the reply quote needs to know of the quoted email's sealed body (facts). */
export interface QuotedBodyFacts {
  /** The body is empty (no quote is added). */
  isEmpty: boolean;
  /** The `cid:` images it shows, to attach again (reattachTrailImages). */
  imgCids: string[];
}

/** QuotedBodyFacts of an email row's body (one encryption-service call). */
export async function quotedBodyFacts(
  email: { body: string | UnreadableString },
  workspaceId: string,
): Promise<QuotedBodyFacts> {
  if (typeof email.body === 'string') return { isEmpty: email.body === '', imgCids: imgCidRefs(email.body) };
  const facts = await readRowFacts(
    'Email',
    email,
    { body: { rawLength: derive.rawLength, imgCids: derive.imgCids } },
    workspaceId,
  );
  return { isEmpty: (facts.body?.rawLength ?? 0) === 0, imgCids: facts.body?.imgCids ?? [] };
}

/**
 * The reply with the previous email quoted below it (Gmail's trail). The quoted body is a sealed
 * part, so the result is a mail text joined where the mail is built (mailMime / mailText).
 */
export const appendReplyQuote = (body: string, prev: PrevEmail, prevFacts: QuotedBodyFacts): MailText => {
  if (prevFacts.isEmpty) return body;
  if (hasExistingQuote(body)) return body;

  const date = prev.createdAt instanceof Date ? prev.createdAt : new Date(prev.createdAt);
  const dateLabel = date.toLocaleString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });

  const attribution = `On ${escapeHtml(dateLabel)}, ${escapeHtml(prev.from)} wrote:`;
  const quoteHead = [
    `<br>`,
    `<div class="gmail_quote gmail_quote_container">`,
    `<div dir="ltr" class="gmail_attr">${attribution}<br></div>`,
    `<blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">`,
  ].join('');
  const quoteTail = [`</blockquote>`, `</div>`].join('');

  return [body, quoteHead, prev.body, quoteTail];
};

/**
 * A reply's base subject from the thread's first email (sealed): its leading "Re:" prefixes removed
 * and trimmed, where the mail is built (the `stripReplyPrefix` step). Plain text is done here.
 */
export function replyBaseSubject(subject: string | UnreadableString): MailText {
  if (typeof subject === 'string') return stripReplyPrefix(subject).trim();
  return [{ sealed: subject, steps: ['stripReplyPrefix', 'trim'] }];
}
