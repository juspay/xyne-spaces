// A desk mailbox's Gmail message (the users.messages.get resource, format `full`, as JSON), read here
// so the backend never parses it: the facts it may read (extract.ts `gmailMessage`) and the texts it
// stores sealed (compose `gmailMessageText`). The same parsing GoogleService.parseEmailData and
// GoogleTransformer ran on the plaintext.
import { cleanEmailBodyHtml, cleanEmailBodyText, stripReplyPrefix } from './deskEmail.js';

interface GmailHeader {
  name?: string;
  value?: string;
}

interface GmailPart {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: { attachmentId?: string; size?: number; data?: string };
  parts?: GmailPart[];
}

interface GmailMessageResource {
  id?: string;
  threadId?: string;
  labelIds?: string[];
  internalDate?: string;
  payload?: GmailPart;
}

/** One attachment-like part, as GoogleService.extractAttachments listed it. */
export interface GmailMessageAttachment {
  partId: string | null;
  /** Set when the bytes need an attachments.get call. */
  attachmentId: string | null;
  /** The bytes are in the message itself (a small `cid:` image), base64url. */
  inlineData: string | null;
  filename: string;
  mimeType: string;
  size: number;
  contentId: string | null;
}

/** The message as the backend used to hold it (ParsedEmailData), plaintext, never leaving this package. */
export interface ParsedGmailMessage {
  id: string | null;
  threadId: string | null;
  labelIds: string[];
  internalDate: string | null;
  subject: string | null;
  from: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo: string[];
  date: string | null;
  rfcMessageId: string | null;
  inReplyTo: string | null;
  references: string[];
  textBody: string | null;
  htmlBody: string | null;
  attachments: GmailMessageAttachment[];
}

/** The parts of a message compose `gmailMessageText` returns. */
export const GMAIL_MESSAGE_TEXT_PARTS = ['subject', 'ticketTitle', 'body', 'senderName', 'attachmentName', 'attachmentData'] as const;
export type GmailMessageTextPart = (typeof GMAIL_MESSAGE_TEXT_PARTS)[number];

/**
 * A message is at most this many characters: the egress gateway reads a sealed answer up to 16 MB, so nothing
 * larger is a real message. Larger input is refused with fixed text before it is parsed.
 */
export const MAX_GMAIL_MESSAGE_CHARS = 16 * 1024 * 1024;

/**
 * The last message parsed, with its parse: within one request the parts of a message (in a compose batch its subject,
 * body, sender name and each attachment's name and bytes) share one parse instead of one each. The facts
 * (`/extract-batch`) and the texts (`/compose-batch`) come in separate requests, so a message is parsed twice in all.
 * The transformer forgets it at the end of every request (forgetParsedGmailMessage), so no message's plaintext stays
 * in the process after its request.
 */
let lastParsed: { json: string; parsed: ParsedGmailMessage } | null = null;

/** Drops the remembered parse (and with it the cleaned body). The transformer calls it when a request ends. */
export function forgetParsedGmailMessage(): void {
  lastParsed = null;
}

export function parseGmailMessage(json: string): ParsedGmailMessage {
  if (json.length > MAX_GMAIL_MESSAGE_CHARS) throw new Error('Gmail message too large');
  if (lastParsed?.json === json) return lastParsed.parsed;
  const parsed = parseGmailMessageOnce(json);
  lastParsed = { json, parsed };
  return parsed;
}

function parseGmailMessageOnce(json: string): ParsedGmailMessage {
  const message = JSON.parse(json) as GmailMessageResource;
  const headers = message.payload?.headers ?? [];
  const header = (name: string): string | null =>
    headers.find(h => typeof h.name === 'string' && h.name.toLowerCase() === name.toLowerCase())?.value ?? null;
  const { textBody, htmlBody } = extractBody(message.payload);
  return {
    id: typeof message.id === 'string' ? message.id : null,
    threadId: typeof message.threadId === 'string' ? message.threadId : null,
    labelIds: Array.isArray(message.labelIds) ? message.labelIds.filter((l): l is string => typeof l === 'string') : [],
    internalDate: typeof message.internalDate === 'string' ? message.internalDate : null,
    subject: header('Subject'),
    from: header('From'),
    to: parseEmailList(header('To')),
    cc: parseEmailList(header('Cc')),
    bcc: parseEmailList(header('Bcc')),
    replyTo: parseEmailList(header('Reply-To')),
    date: header('Date'),
    rfcMessageId: header('Message-ID') ?? header('Message-Id'),
    inReplyTo: header('In-Reply-To'),
    references: header('References')?.split(/\s+/).filter(Boolean) ?? [],
    textBody,
    htmlBody,
    attachments: extractAttachments(message.payload),
  };
}

/** Each parsed message's cleaned body, computed once (DOMPurify runs once per message, not once per part). */
const cleanedBodies = new WeakMap<ParsedGmailMessage, string>();

/** The cleaned body the desk stores (GoogleTransformer.formatContent): HTML, else text (newlines as `<br>`). */
export function gmailMessageBody(parsed: ParsedGmailMessage): string {
  const cached = cleanedBodies.get(parsed);
  if (cached !== undefined) return cached;
  const body = parsed.htmlBody ? cleanEmailBodyHtml(parsed.htmlBody) : parsed.textBody ? cleanEmailBodyText(parsed.textBody) : '';
  cleanedBodies.set(parsed, body);
  return body;
}

/** One text of the message, for compose `gmailMessageText`. */
export function gmailMessageText(parsed: ParsedGmailMessage, part: GmailMessageTextPart, index?: number): string {
  switch (part) {
    case 'subject':
      return parsed.subject ?? '';
    case 'ticketTitle':
      // createConversationWithEmailTx: the subject without reply / forward prefixes, else the subject.
      return (parsed.subject ? stripReplyPrefix(parsed.subject) : '') || (parsed.subject ?? '');
    case 'body':
      return gmailMessageBody(parsed);
    case 'senderName':
      return senderName(parsed.from);
    case 'attachmentName':
      return index === undefined ? '' : (parsed.attachments[index]?.filename ?? '');
    case 'attachmentData':
      // An inline (`cid:`) part's bytes as Gmail sends them (base64url), for seal-chunks' sourceValue.
      return index === undefined ? '' : (parsed.attachments[index]?.inlineData ?? '');
  }
}

/** The address inside `<…>` of a `Name <address>` header, else the header when it is an address. */
export function senderAddress(from: string | null): string | null {
  if (!from) return null;
  return angleBracket(from) ?? (from.includes('@') ? from.trim() : null);
}

/** GoogleTransformer.extractAuthor's name: the display name, else the address, else 'Unknown'. */
function senderName(from: string | null): string {
  if (!from) return 'Unknown';
  // Header values are outside input: plain scans, not backtracking regexes (they stay linear).
  const open = from.indexOf('<');
  const name = open === -1 ? undefined : from.slice(0, open).trim() || undefined;
  return name || senderAddress(from) || 'Unknown';
}

/** The text inside the first `<…>` (at least one character, on one line); null when there is none. */
function angleBracket(value: string): string | null {
  let open = value.indexOf('<');
  while (open !== -1) {
    const close = value.indexOf('>', open + 2);
    if (close === -1) return null;
    const inside = value.slice(open + 1, close);
    if (!inside.includes('\n')) return inside;
    open = value.indexOf('<', open + 1);
  }
  return null;
}

/** The first token (between spaces and angle brackets) with an `@` inside it, as `[^\s<>]+@[^\s<>]+` matched. */
function addressToken(value: string): string | null {
  return value.split(/[\s<>]+/).find(token => token.length >= 3 && token.slice(1, -1).includes('@')) ?? null;
}

/** `value` without its leading `<`s and trailing `>`s (as `/^<+|>+$/g` removed them). */
function trimAngleBrackets(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === '<') start++;
  while (end > start && value[end - 1] === '>') end--;
  return value.slice(start, end);
}

/** The addresses of an address-list header (GoogleService parseEmailList). */
function parseEmailList(value: string | null): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map(entry => (angleBracket(entry) ?? addressToken(entry) ?? entry).trim())
    .filter(entry => entry.includes('@'));
}

/** Base64url to UTF-8 text; '' when it does not decode. */
function decodeBase64Url(data: string): string {
  try {
    return new TextDecoder().decode(base64UrlToBytes(data));
  } catch {
    return '';
  }
}

export function base64UrlToBytes(data: string): Uint8Array {
  const base64 = data.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
  return Uint8Array.from(atob(padded), c => c.charCodeAt(0));
}

/** The last `text/plain` and the last `text/html` part with data (GoogleService.extractBody). */
function extractBody(payload: GmailPart | undefined): { textBody: string | null; htmlBody: string | null } {
  let textBody: string | null = null;
  let htmlBody: string | null = null;
  const walk = (part: GmailPart): void => {
    if (part.mimeType === 'text/plain' && part.body?.data) textBody = decodeBase64Url(part.body.data);
    else if (part.mimeType === 'text/html' && part.body?.data) htmlBody = decodeBase64Url(part.body.data);
    part.parts?.forEach(walk);
  };
  // The body may be on the payload itself or in its parts.
  if (payload?.body?.data) walk(payload);
  payload?.parts?.forEach(walk);
  return { textBody, htmlBody };
}

function partHeader(part: GmailPart, name: string): string | undefined {
  return part.headers?.find(h => h.name?.toLowerCase() === name.toLowerCase())?.value;
}

/**
 * Every attachment-like part (GoogleService.extractAttachments): a part with an attachment id, or a
 * small `cid:` image whose bytes are in the message. A part without a file name is named after its
 * content id, else its part id (else its place in the list, where the backend used a random one).
 */
function extractAttachments(payload: GmailPart | undefined): GmailMessageAttachment[] {
  const attachments: GmailMessageAttachment[] = [];
  const walk = (part: GmailPart): void => {
    const body = part.body;
    if (body) {
      const rawCid = partHeader(part, 'Content-ID');
      // RFC 2392: optional surrounding angle brackets, repeated brackets and whitespace tolerated.
      const contentId = rawCid ? trimAngleBrackets(rawCid.trim()).trim() || null : null;
      const partId = typeof part.partId === 'string' ? part.partId : null;
      const filename =
        part.filename && part.filename.length > 0
          ? part.filename
          : contentId
            ? `inline-${contentId}`
            : `attachment-${partId ?? attachments.length}`;
      const mimeType = part.mimeType || 'application/octet-stream';
      const size = typeof body.size === 'number' ? body.size : 0;
      if (body.attachmentId) {
        attachments.push({ partId, attachmentId: body.attachmentId, inlineData: null, filename, mimeType, size, contentId });
      } else if (body.data && contentId && mimeType.toLowerCase().startsWith('image/')) {
        attachments.push({ partId, attachmentId: null, inlineData: body.data, filename, mimeType, size, contentId });
      }
    }
    part.parts?.forEach(walk);
  };
  payload?.parts?.forEach(walk);
  return attachments;
}
