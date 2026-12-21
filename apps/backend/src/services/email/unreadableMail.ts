/**
 * Outbound mail that may carry sealed text (a call's title in an invite, a canvas title in an
 * attachment's name). The backend never reads that text, so:
 * - Gmail: the whole message is built by the `mailMime` compose template and sent as
 *   `{ raw: <box> }`, which the egress gateway opens as one whole value.
 * - Microsoft Graph: JSON; each sealed field is a box built by `mailText`, sent as a whole value
 *   through `sendExternal` (`microsoft-graph`).
 * Mail with no sealed part is built here with the same builder and sent as before.
 *
 * DLP tokens never go out in a mail: both builders turn them into placeholders, or, inside a
 * reply to the customer (withCustomerReplyDlp), into their real values. Plain text is rewritten
 * here; sealed parts by the compose call, before the message is encoded.
 */
import { randomBytes, randomUUID } from 'crypto';
import { buildMailMime, toBase64Url } from '@xyne/transform';
import { mailTextTemplate, mailMimeTemplate, type ComposeInputs } from '@xyne/spec';
import { UnreadableString } from '@xyne/spec';
import { config } from '@/config/env';
import { db } from '@/database/client';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
import { sendExternal } from '@/services/encryption/egress';
import { gatewayAnswerFacts } from '@/services/callAi/gatewayLlm';
import { currentMailEgress, mailEgressValue } from '@/services/dlp/egress';

export type MailTextStep = 'trim' | 'escapeHtml' | 'filenameStem' | 'stripReplyPrefix';

/** One part of a mail text: plain, a sealed value, or a sealed value with steps (see mailText). */
export type MailPart =
  | string
  | UnreadableString
  | { sealed: UnreadableString | null; steps?: MailTextStep[]; fallback?: string };

/** Text that goes into a mail: plain, one sealed value, or parts joined where the mail is built. */
export type MailText = string | UnreadableString | readonly MailPart[];

/** An attachment's bytes, or a text (UTF-8) that may hold sealed parts. */
export type MailAttachmentContent = Buffer | string | { text: MailText };

export interface MailAttachment {
  name: MailText;
  contentType: string;
  content: MailAttachmentContent;
  cid?: string;
}

export interface MailMessage {
  from: string;
  to: string[];
  cc?: string[];
  replyTo?: string;
  inReplyTo?: string;
  references?: string;
  subject: MailText;
  html: MailText;
  text?: MailText;
  attachments?: MailAttachment[];
}

/**
 * The most attachment data one sealed message carries through the encryption service, whose
 * compose request holds the bytes (bytes by reference is a later gateway change).
 */
export const SEALED_MAIL_ATTACHMENT_LIMIT_BYTES = 7 * 1024 * 1024;

export class UnreadableMailTooLargeError extends Error {
  constructor(bytes: number) {
    super(
      `This email carries ${(bytes / (1024 * 1024)).toFixed(1)}MB of attachments with protected text; at most ${
        SEALED_MAIL_ATTACHMENT_LIMIT_BYTES / (1024 * 1024)
      }MB can be sent. Remove an attachment and try again.`,
    );
    this.name = 'SealedMailTooLargeError';
  }
}

type WirePart = string | { sealed: UnreadableString | null; steps?: MailTextStep[]; fallback?: string };

/** A mail text as template parts. */
export function mailTextParts(text: MailText): WirePart[] {
  const parts: readonly MailPart[] = typeof text === 'string' || text instanceof UnreadableString ? [text] : text;
  return parts.map((part) => (part instanceof UnreadableString ? { sealed: part } : part));
}

/** The text, when nothing in it is sealed; null otherwise. */
export function plainMailText(text: MailText): string | null {
  if (typeof text === 'string') return text;
  if (text instanceof UnreadableString) return null;
  let out = '';
  for (const part of text) {
    if (typeof part !== 'string') return null;
    out += part;
  }
  return out;
}

/** Mail texts joined into one (nothing is opened). */
export function concatMailText(...texts: MailText[]): MailPart[] {
  return texts.flatMap((text) => (typeof text === 'string' || text instanceof UnreadableString ? [text] : [...text]));
}

/** A mail text with escapeHtml applied to every part (plain parts here, sealed ones where the mail is built). */
export function escapeHtmlMailText(text: MailText, escape: (plain: string) => string): MailPart[] {
  return concatMailText(text).map((part) => {
    if (typeof part === 'string') return escape(part);
    if (part instanceof UnreadableString) return { sealed: part, steps: ['escapeHtml'] };
    return { ...part, steps: [...(part.steps ?? []), 'escapeHtml'] };
  });
}

export function isUnreadableMailText(text: MailText | undefined): boolean {
  return text !== undefined && plainMailText(text) === null;
}

/** A name for logs and error messages: the name when it is plain, else a generic one. */
export function mailTextLabel(text: MailText, fallback = 'attachment'): string {
  return plainMailText(text) ?? fallback;
}

function isTextContent(content: MailAttachmentContent): content is { text: MailText } {
  return typeof content === 'object' && !Buffer.isBuffer(content);
}

/** The bytes of a content without sealed parts. */
export function plainContentBytes(content: MailAttachmentContent): Buffer | null {
  if (Buffer.isBuffer(content)) return content;
  if (typeof content === 'string') return Buffer.from(content, 'utf8');
  const text = plainMailText(content.text);
  return text === null ? null : Buffer.from(text, 'utf8');
}

/** Bytes of an attachment for size checks; of a text with sealed parts, its plain parts (a title is small). */
export function attachmentByteLength(content: MailAttachmentContent): number {
  const bytes = plainContentBytes(content);
  if (bytes) return bytes.length;
  if (!isTextContent(content)) return 0;
  return concatMailText(content.text).reduce((sum, part) => sum + (typeof part === 'string' ? Buffer.byteLength(part, 'utf8') : 0), 0);
}

function hasUnreadablePart(message: MailMessage): boolean {
  return (
    isUnreadableMailText(message.subject) ||
    isUnreadableMailText(message.html) ||
    isUnreadableMailText(message.text) ||
    (message.attachments ?? []).some(
      (a) => isUnreadableMailText(a.name) || (isTextContent(a.content) && isUnreadableMailText(a.content.text)),
    )
  );
}

/**
 * Gmail's `raw` for a message: the base64url text when nothing in it is sealed, or a box (built
 * by the `mailMime` template under `workspaceId`'s key) to send whole as `{ raw }`.
 */
export async function buildGmailRaw(message: MailMessage, workspaceId?: string): Promise<string | UnreadableString> {
  const random = { boundaryKey: randomBytes(8).toString('hex'), messageId: randomUUID(), date: Date.now() };
  const attachments = message.attachments ?? [];

  if (!hasUnreadablePart(message)) {
    const texts = await mailEgressValue(
      {
        subject: plainMailText(message.subject) ?? '',
        html: plainMailText(message.html) ?? '',
        ...(message.text !== undefined && { text: plainMailText(message.text) ?? '' }),
      },
      workspaceId,
      'gmail',
    );
    const raw = buildMailMime({
      from: message.from,
      to: message.to,
      ...(message.cc && { cc: message.cc }),
      ...(message.replyTo && { replyTo: message.replyTo }),
      ...(message.inReplyTo && { inReplyTo: message.inReplyTo }),
      ...(message.references && { references: message.references }),
      ...texts,
      attachments: attachments.map((a) => ({
        name: plainMailText(a.name) ?? '',
        contentType: a.contentType,
        ...(a.cid && { cid: a.cid }),
        content: { base64: (plainContentBytes(a.content) ?? Buffer.alloc(0)).toString('base64') },
      })),
      ...random,
    });
    return toBase64Url(Buffer.from(raw, 'utf8').toString('base64'));
  }

  if (!workspaceId) throw new Error('A mail with protected text needs its workspace');
  const binaryBytes = attachments.reduce((sum, a) => sum + (isTextContent(a.content) ? 0 : attachmentByteLength(a.content)), 0);
  if (config.enc.enableDbEncryption && binaryBytes > SEALED_MAIL_ATTACHMENT_LIMIT_BYTES) {
    throw new UnreadableMailTooLargeError(binaryBytes);
  }

  const inputs: ComposeInputs<typeof mailMimeTemplate> = {
    from: message.from,
    to: message.to,
    ...(message.cc && { cc: message.cc }),
    ...(message.replyTo && { replyTo: message.replyTo }),
    ...(message.inReplyTo && { inReplyTo: message.inReplyTo }),
    ...(message.references && { references: message.references }),
    subject: mailTextParts(message.subject),
    html: mailTextParts(message.html),
    ...(message.text !== undefined && { text: mailTextParts(message.text) }),
    attachments: attachments.map((a) => ({
      name: mailTextParts(a.name),
      contentType: a.contentType,
      ...(a.cid && { cid: a.cid }),
      content: isTextContent(a.content)
        ? { text: mailTextParts(a.content.text) }
        : { base64: (plainContentBytes(a.content) ?? Buffer.alloc(0)).toString('base64') },
    })),
    ...random,
  };
  const result = await composeSafe({ template: mailMimeTemplate, inputs }, { workspaceId, egress: currentMailEgress() });
  if (result.unchanged) throw new Error('mailMime compose returned no message');
  return result.value;
}

const GMAIL_SEND_PATH = '/gmail/v1/users/me/messages/send';

/**
 * Sends a sealed `raw` through the egress gateway (`gmail` target) with the mailbox's access
 * token, or direct when the gateway is off. A plain `raw` keeps going through the Gmail client.
 */
export async function sendUnreadableGmailRaw(params: {
  /** The whole message: sealed when it holds protected text, else as built. */
  raw: UnreadableString | string;
  accessToken: string;
  threadId?: string;
  /** Required for a sealed message (its values are opened under this workspace's keys). */
  workspaceId?: string;
}): Promise<{ id: string; threadId: string }> {
  if (typeof params.raw !== 'string' && !params.workspaceId) {
    throw new Error('A mail with protected text needs its workspace');
  }
  const authorization = `Bearer ${params.accessToken}`;
  const response = await sendExternal({
    // The answer comes back encrypted for this lane: its ids are read as facts.
    target: { type: 'gmail', path: GMAIL_SEND_PATH, authorization, encryptReply: true },
    direct: { url: `https://gmail.googleapis.com${GMAIL_SEND_PATH}`, headers: { Authorization: authorization } },
    body: { raw: params.raw, ...(params.threadId && { threadId: params.threadId }) },
    workspaceId: params.workspaceId,
    operation: 'gmail.messages.send',
  });
  if (response.status < 200 || response.status >= 300) {
    // The status only: Google's error message is encrypted with the rest of the answer.
    throw new Error(`Gmail send failed (${response.status})`);
  }
  // The answer's rule is factsOnly (only its ids are read, nothing is stored): no workspace key needed.
  const facts = await gatewayAnswerFacts('gmailSendResult', { ...response, body: parseJsonBody(response.body) }, params.workspaceId ?? '');
  return { id: facts.id?.externalId ?? '', threadId: facts.threadId?.externalId ?? params.threadId ?? '' };
}

function parseJsonBody(body: unknown): unknown {
  if (typeof body !== 'string') return body;
  try {
    return body ? JSON.parse(body) : null;
  } catch {
    return body;
  }
}

/**
 * One JSON field of a Graph request: the text when it is plain (base64 of its UTF-8 bytes with
 * `encoding: 'base64'`), else a box built by `mailText`, sent whole.
 */
export async function graphMailField(
  text: MailText,
  workspaceId: string | undefined,
  encoding: 'text' | 'base64' = 'text',
): Promise<string | UnreadableString> {
  const held = plainMailText(text);
  if (held !== null) {
    const plain = await mailEgressValue(held, workspaceId, 'graph');
    return encoding === 'base64' ? Buffer.from(plain, 'utf8').toString('base64') : plain;
  }
  if (!workspaceId) throw new Error('A mail with protected text needs its workspace');
  const result = await composeSafe(
    { template: mailTextTemplate, inputs: { parts: mailTextParts(text), encoding } },
    { workspaceId, egress: currentMailEgress() },
  );
  if (result.unchanged) throw new Error('mailText compose returned no value');
  return result.value;
}

/** Whether a JSON body holds a box anywhere. */
function holdsBox(value: unknown): boolean {
  if (value instanceof UnreadableString) return true;
  if (Array.isArray(value)) return value.some(holdsBox);
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.values(value).some(holdsBox);
  }
  return false;
}

/** A Graph answer as the callers read it. */
export interface GraphAnswer {
  ok: boolean;
  status: number;
  text: () => Promise<string>;
  json: () => Promise<unknown>;
}

/**
 * A Microsoft Graph JSON request (`url` under config.microsoftGraph.baseUrl). With a box in the
 * body it goes through `sendExternal` (`microsoft-graph`, path `/v1.0/…`); without one, by fetch as before.
 */
export async function graphJsonRequest(params: {
  url: string;
  method: string;
  accessToken: string;
  body: unknown;
  workspaceId?: string;
  operation: string;
  /**
   * The answer's fields the caller reads (GATEWAY_ANSWERS): through the gateway the answer comes
   * back encrypted, so `json()` gives only these, as facts (ids, links), and `text()` only the status.
   */
  answer?: 'outlookDraft' | 'outlookUploadSession';
}): Promise<GraphAnswer> {
  const authorization = `Bearer ${params.accessToken}`;
  if (!holdsBox(params.body)) {
    const res = await fetch(params.url, {
      method: params.method,
      headers: { Authorization: authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify(params.body),
    });
    return { ok: res.ok, status: res.status, text: () => res.text(), json: () => res.json() };
  }
  if (!params.workspaceId) throw new Error('A mail with protected text needs its workspace');
  const response = await sendExternal({
    direct: { url: params.url, method: params.method, headers: { Authorization: authorization } },
    body: params.body,
    workspaceId: params.workspaceId,
    operation: params.operation,
  });
  const parsed = parseJsonBody(response.body);
  const ok = response.status >= 200 && response.status < 300;
  if (!response.viaGateway) {
    return {
      ok,
      status: response.status,
      text: async () => (typeof parsed === 'string' ? parsed : JSON.stringify(parsed ?? null)),
      json: async () => parsed,
    };
  }
  // Through the gateway the answer is encrypted for this lane: never opened here.
  const workspaceId = params.workspaceId;
  const answer = params.answer;
  return {
    ok,
    status: response.status,
    text: async () => `HTTP ${response.status}`,
    json: async () => {
      if (!answer || !ok) return {};
      const facts = await gatewayAnswerFacts(answer, { ...response, body: parsed }, workspaceId);
      return answer === 'outlookDraft'
        ? {
            id: facts.id?.messageRef ?? undefined,
            internetMessageId: facts.internetMessageId?.messageRef ?? undefined,
            conversationId: facts.conversationId?.messageRef ?? undefined,
          }
        : { uploadUrl: facts.uploadUrl?.httpsUrl ?? undefined };
    },
  };
}

/** The workspace of a desk mailbox (ExternalSource), for the keys its sealed mail is built under. */
export async function workspaceIdOfSource(sourceId: string): Promise<string | undefined> {
  const source = await db.externalSource.findUnique({ where: { id: sourceId }, select: { workspaceId: true } });
  return source?.workspaceId;
}
