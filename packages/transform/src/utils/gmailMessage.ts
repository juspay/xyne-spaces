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
export const GMAIL_MESSAGE_TEXT_PARTS = ['subject', 'ticketTitle', 'body', 'senderName', 'attachmentName'] as const;
export type GmailMessageTextPart = (typeof GMAIL_MESSAGE_TEXT_PARTS)[number];

export function parseGmailMessage(json: string): ParsedGmailMessage {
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

/** The cleaned body the desk stores (GoogleTransformer.formatContent): HTML, else text (newlines as `<br>`). */
export function gmailMessageBody(parsed: ParsedGmailMessage): string {
  if (parsed.htmlBody) return cleanEmailBodyHtml(parsed.htmlBody);
  if (parsed.textBody) return cleanEmailBodyText(parsed.textBody);
  return '';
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
  const name = from.match(/^(.*?)\s*</)?.[1]?.trim() || undefined;
  return name || senderAddress(from) || 'Unknown';
}

function angleBracket(value: string): string | null {
  return value.match(/<(.+?)>/)?.[1] ?? null;
}

/** The addresses of an address-list header (GoogleService parseEmailList). */
function parseEmailList(value: string | null): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map(entry => {
      const match = entry.match(/<(.+?)>/) || entry.match(/([^\s<>]+@[^\s<>]+)/);
      return match ? match[1]!.trim() : entry.trim();
    })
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
      const contentId = rawCid ? rawCid.trim().replace(/^<+|>+$/g, '').trim() || null : null;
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
