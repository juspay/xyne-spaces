// Desk email text (emails.subject / emails.body are sealed): the logic the backend ran on the
// plaintext, now run here as facts (extract.ts) and compose templates (compose.ts).
import type { SubjectPriority, TelephonyCallState } from '@xyne/spec';
import DOMPurify from 'isomorphic-dompurify';

/** Leading `Re:` / `Fwd:` / `Fw:` (repeated, any case), as emailService's SUBJECT_PREFIX_REGEX. */
export const SUBJECT_PREFIX_REGEX = /^\s*(?:(?:re|fwd|fw)\s*:\s*)+/i;

/** A subject without its reply / forward prefixes, trimmed. */
export function stripReplyPrefix(subject: string): string {
  return subject.replace(SUBJECT_PREFIX_REGEX, '').trim();
}

/** A new ticket's title for an email subject. */
export function emailTicketTitle(subject: string): string {
  return subject.replace(SUBJECT_PREFIX_REGEX, '').trim() || subject;
}

/** A ticket's priority from keywords in its email subject (emailService.derivePriorityFromSubject). */
export function subjectPriority(subject: string): SubjectPriority {
  const normalized = subject.replace(SUBJECT_PREFIX_REGEX, '').toLowerCase();
  if (/\b(critical|sev0|p0)\b/.test(normalized)) return 'CRITICAL';
  if (/\b(urgent|high|sev1|p1)\b/.test(normalized)) return 'HIGH';
  if (/\b(medium|normal|sev2|p2)\b/.test(normalized)) return 'MEDIUM';
  return 'LOW';
}

/** Every `cid:<value>` an `<img>` tag of the HTML references (reattachTrailImages). */
export function imgCids(html: string): string[] {
  const cids = new Set<string>();
  const imgRe = /<img\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = imgRe.exec(html)) !== null) {
    const srcMatch = /src=["']cid:([^"'\s>]+)["']/i.exec(match[0]);
    if (srcMatch?.[1]) cids.add(srcMatch[1].trim());
  }
  return [...cids];
}

/** How a stored placeholder for a locked / unreadable XChat message starts (x/transformer.ts). */
export const XCHAT_PLACEHOLDER_MARK = '🔒 Encrypted XChat message';

export function isXChatPlaceholder(body: string): boolean {
  return body.startsWith(XCHAT_PLACEHOLDER_MARK);
}

// ─── reply quote ─────────────────────────────────────────────────────────────────────────────────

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

/** Whether a reply's HTML already holds a quoted mail (it is then sent as it is). */
export function hasExistingQuote(body: string): boolean {
  return HAS_EXISTING_QUOTE_MARKERS.some((re) => re.test(body));
}

const escapeQuoteHtml = (raw: string): string =>
  raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A reply's HTML with the previous mail quoted under it, Gmail style (utils/replyQuote.ts). */
export function replyQuoteHtml(input: { body: string; quoted: string; from: string; dateLabel: string }): string {
  if (!input.quoted || hasExistingQuote(input.body)) return input.body;
  const attribution = `On ${escapeQuoteHtml(input.dateLabel)}, ${escapeQuoteHtml(input.from)} wrote:`;
  return (
    input.body +
    [
      `<br>`,
      `<div class="gmail_quote gmail_quote_container">`,
      `<div dir="ltr" class="gmail_attr">${attribution}<br></div>`,
      `<blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">`,
      input.quoted,
      `</blockquote>`,
      `</div>`,
    ].join('')
  );
}

// ─── telephony call body ─────────────────────────────────────────────────────────────────────────

/** Connections whose calls are stored as desk emails (backend services/telephony/callProviderIds.ts). */
export const CALL_PROVIDER_IDS = ['ozonetel'] as const;
export type CallProviderId = (typeof CALL_PROVIDER_IDS)[number];

/** True for ExternalSource.sourceType values that are call-provider connections. */
export function isCallProviderSourceType(value: unknown): value is CallProviderId {
  return typeof value === 'string' && (CALL_PROVIDER_IDS as readonly string[]).includes(value);
}

/** The call body's keys, in the order the backend wrote them (telephonyEmailService buildEmailBody). */
const CALL_BODY_KEYS = [
  'provider', 'from', 'agent', 'monitorUcid', 'ucid', 'uui', 'callType', 'campaignName', 'startTime', 'endTime',
  'duration', 'status', 'transferType', 'transferredTo', 'recording', 'disposition', 'comments', 'transcription',
] as const;

/** The plain keys of a call body: everything but the agent's disposition / comments and the AI summary. */
const CALL_STATE_KEYS = [
  'from', 'agent', 'monitorUcid', 'ucid', 'uui', 'callType', 'campaignName', 'startTime', 'endTime',
  'duration', 'status', 'transferType', 'transferredTo', 'recording',
] as const;

const TRANSCRIPTION_STATUSES: ReadonlySet<string> = new Set(['queued', 'processing', 'done', 'failed']);

function parseCallBody(body: string): Record<string, unknown> | null {
  try {
    const payload = JSON.parse(body) as unknown;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    return isCallProviderSourceType((payload as Record<string, unknown>).provider) ? (payload as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * A telephony call email's body as the backend may read it: the call's plain state, and the
 * transcription state with whether it has a summary (not the summary). Null when the body is not
 * a call-provider payload.
 */
export function telephonyCallState(body: string): TelephonyCallState | null {
  const payload = parseCallBody(body);
  if (!payload) return null;
  const state: TelephonyCallState = { provider: payload.provider as string };
  for (const key of CALL_STATE_KEYS) {
    if (typeof payload[key] === 'string') state[key] = payload[key] as string;
  }
  const raw = payload.transcription as Record<string, unknown> | undefined;
  if (raw && typeof raw === 'object' && typeof raw.status === 'string' && TRANSCRIPTION_STATUSES.has(raw.status)) {
    state.transcription = {
      status: raw.status as NonNullable<TelephonyCallState['transcription']>['status'],
      ...(typeof raw.error === 'string' && raw.error.trim() && { error: raw.error.trim() }),
      ...(typeof raw.attachmentId === 'string' && raw.attachmentId.trim() && { attachmentId: raw.attachmentId }),
      updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : new Date(0).toISOString(),
      hasSummary: typeof raw.summary === 'string' && raw.summary.trim() !== '',
    };
  }
  return state;
}

/** The AI summary stored in a call body, trimmed; '' when there is none. */
export function telephonyCallSummary(body: string): string {
  const summary = (parseCallBody(body)?.transcription as { summary?: unknown } | undefined)?.summary;
  return typeof summary === 'string' ? summary.trim() : '';
}

/** What telephonyCallBody may take from the stored body when `payload` has no value for it. */
export type TelephonyCallBodyKeep = 'disposition' | 'comments' | 'transcription' | 'transcriptionSummary';

/**
 * A call body: `payload` (the plain state the backend built), with the keys in `keep` taken from
 * the stored body (`previous`) when `payload` has none: the disposition and comments, the whole
 * transcription state, or (`transcriptionSummary`) just the summary of the transcription `payload`
 * sets. A stored body that is not a call payload gives nothing.
 */
export function buildTelephonyCallBody(input: { previous: string | null; payload: Record<string, unknown>; keep: readonly TelephonyCallBodyKeep[] }): string {
  const previous = input.previous ? parseCallBody(input.previous) : null;
  const merged: Record<string, unknown> = { ...input.payload };
  for (const key of input.keep) {
    if (key === 'transcriptionSummary') {
      const summary = (previous?.transcription as { summary?: unknown } | undefined)?.summary;
      const transcription = merged.transcription as Record<string, unknown> | undefined;
      if (transcription && transcription.summary === undefined && typeof summary === 'string' && summary.trim()) {
        merged.transcription = { ...transcription, summary: summary.trim() };
      }
    } else if (merged[key] === undefined && previous?.[key] !== undefined) {
      merged[key] = previous[key];
    }
  }
  const ordered: Record<string, unknown> = {};
  for (const key of CALL_BODY_KEYS) if (merged[key] !== undefined) ordered[key] = merged[key];
  for (const [key, value] of Object.entries(merged)) if (!(key in ordered) && value !== undefined) ordered[key] = value;
  return JSON.stringify(ordered);
}

// ─── tag generation context ──────────────────────────────────────────────────────────────────────

/** An email's own new text for tag generation: quotes, attributions, tags and disclaimers removed (tags/deskEmail.ts). */
export function tagContextText(html: string): string {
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

/** A ticket thread as tag generation reads it: the subject, then each email (label, sender, date, own text). */
export function deskEmailTagContext(input: {
  subject: string;
  emails: readonly { label: string; from: string; date: string; body: string }[];
}): string {
  const sections = input.emails.map((e) => `${e.label}\nFrom: ${e.from}\nDate: ${e.date}\n\n${tagContextText(e.body)}`);
  return `Subject: ${input.subject}\n\n${sections.join('\n\n---\n\n')}`;
}

// ─── desk email bodies (moved from the backend's contentUtils, unchanged) ───────────────────────

export function sanitizeEmailBodyHtml(html: string): string {
  if (!html) return '';
  return DOMPurify.sanitize(html);
}

/**
 * `html` without every `open … close` span (both included), found by plain scans so it stays linear on
 * any input: an email body is outside input, and a lazy regex over it is quadratic on many unclosed
 * openings. An opening with no close is kept as it is (DOMPurify below handles what remains).
 */
function removeSpans(html: string, open: string, close: string, opensHere: (lower: string, at: number) => boolean = () => true): string {
  const lower = html.toLowerCase();
  let out = '';
  let from = 0;
  let at = lower.indexOf(open, from);
  while (at !== -1) {
    if (!opensHere(lower, at)) {
      at = lower.indexOf(open, at + 1);
      continue;
    }
    const end = lower.indexOf(close, at + open.length);
    if (end === -1) break;
    out += html.slice(from, at);
    from = end + close.length;
    at = lower.indexOf(open, from);
  }
  return out + html.slice(from);
}

/** `<tag` starts a tag of that name: the next character ends the name (`\b`), so `<styles>` is not `<style>`. */
const tagNameEnds = (tag: string) => (lower: string, at: number): boolean => !/[a-z0-9_]/.test(lower.charAt(at + tag.length));

/** `<tag …>…</tag …>` spans removed: the closing tag may carry spaces before its `>` (`</script >`). */
function removeElements(html: string, tag: string): string {
  const open = `<${tag}`;
  const lower = html.toLowerCase();
  let out = '';
  let from = 0;
  let at = lower.indexOf(open, from);
  while (at !== -1) {
    if (!tagNameEnds(open)(lower, at)) {
      at = lower.indexOf(open, at + 1);
      continue;
    }
    const closeAt = lower.indexOf(`</${tag}`, lower.indexOf('>', at));
    const closeEnd = closeAt === -1 ? -1 : lower.indexOf('>', closeAt);
    if (lower.indexOf('>', at) === -1 || closeEnd === -1) break;
    out += html.slice(from, at);
    from = closeEnd + 1;
    at = lower.indexOf(open, from);
  }
  return out + html.slice(from);
}

export function cleanEmailBodyHtml(html: string): string {
  if (!html?.trim()) return html;

  // Comments, <style> and <script> out before sanitizing (DOMPurify is what makes the HTML safe).
  const working = removeElements(removeElements(removeSpans(html, '<!--', '-->'), 'style'), 'script');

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
