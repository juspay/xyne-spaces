/**
 * Outbound mail that may carry sealed text (a call's title in an invite, a canvas title in an
 * attachment's name). The backend never reads that text, so:
 * - Gmail: the whole message is built by the `mailMime` compose template and sent as
 *   `{ raw: <box> }`, which the egress gateway opens as one whole value.
 * - Microsoft Graph: JSON; each sealed field is a box built by `area3MailText`, sent as a whole value
 *   through `sendExternal` (`microsoft-graph`).
 * Mail with no sealed part is built here with the same builder and sent as before.
 */
import { randomBytes, randomUUID } from 'crypto';
import {
  UnreadableString,
  area3MailTextTemplate,
  buildMailMime,
  mailMimeTemplate,
  toBase64Url,
  type ComposeInputs,
} from '@xyne/shared';
import { config } from '@/config/env';
import { db } from '@/database/client';
import { composeSafe } from '@/services/encryption/compose';
import { sendExternal } from '@/services/encryption/egress';
import { openGatewayAnswer } from '@/services/encryption/gatewayAnswer';

export type MailTextStep = 'trim' | 'escapeHtml' | 'filenameStem';

/** One part of a mail text: plain, a sealed value, or a sealed value with steps (see area3MailText). */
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

export class SealedMailTooLargeError extends Error {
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

export function isSealedMailText(text: MailText | undefined): boolean {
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

function hasSealedPart(message: MailMessage): boolean {
  return (
    isSealedMailText(message.subject) ||
    isSealedMailText(message.html) ||
    isSealedMailText(message.text) ||
    (message.attachments ?? []).some(
      (a) => isSealedMailText(a.name) || (isTextContent(a.content) && isSealedMailText(a.content.text)),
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

  if (!hasSealedPart(message)) {
    const raw = buildMailMime({
      from: message.from,
      to: message.to,
      ...(message.cc && { cc: message.cc }),
      ...(message.replyTo && { replyTo: message.replyTo }),
      ...(message.inReplyTo && { inReplyTo: message.inReplyTo }),
      ...(message.references && { references: message.references }),
      subject: plainMailText(message.subject) ?? '',
      html: plainMailText(message.html) ?? '',
      ...(message.text !== undefined && { text: plainMailText(message.text) ?? '' }),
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
  if (config.enc.apiClientEncryptionEnabled && binaryBytes > SEALED_MAIL_ATTACHMENT_LIMIT_BYTES) {
    throw new SealedMailTooLargeError(binaryBytes);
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
  const result = await composeSafe({ template: mailMimeTemplate, inputs }, { workspaceId });
  if (result.unchanged) throw new Error('mailMime compose returned no message');
  return result.value;
}

const GMAIL_SEND_PATH = '/gmail/v1/users/me/messages/send';

/**
 * Sends a sealed `raw` through the egress gateway (`gmail` target) with the mailbox's access
 * token, or direct when the gateway is off. A plain `raw` keeps going through the Gmail client.
 */
export async function sendSealedGmailRaw(params: {
  raw: UnreadableString;
  accessToken: string;
  threadId?: string;
  workspaceId: string;
}): Promise<{ id: string; threadId: string }> {
  const authorization = `Bearer ${params.accessToken}`;
  const response = await sendExternal({
    target: { type: 'gmail', path: GMAIL_SEND_PATH, authorization },
    direct: { url: `https://gmail.googleapis.com${GMAIL_SEND_PATH}`, headers: { Authorization: authorization } },
    body: { raw: params.raw, ...(params.threadId && { threadId: params.threadId }) },
    workspaceId: params.workspaceId,
    operation: 'gmail.messages.send',
  });
  const body = parseJsonBody(response.body) as { id?: string; threadId?: string; error?: { message?: string } } | null;
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Gmail send failed (${response.status}): ${body?.error?.message ?? 'unknown error'}`);
  }
  return { id: body?.id ?? '', threadId: body?.threadId ?? params.threadId ?? '' };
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
 * `encoding: 'base64'`), else a box built by `area3MailText`, sent whole.
 */
export async function graphMailField(
  text: MailText,
  workspaceId: string | undefined,
  encoding: 'text' | 'base64' = 'text',
): Promise<string | UnreadableString> {
  const plain = plainMailText(text);
  if (plain !== null) return encoding === 'base64' ? Buffer.from(plain, 'utf8').toString('base64') : plain;
  if (!workspaceId) throw new Error('A mail with protected text needs its workspace');
  const result = await composeSafe(
    { template: area3MailTextTemplate, inputs: { parts: mailTextParts(text), encoding } },
    { workspaceId },
  );
  if (result.unchanged) throw new Error('area3MailText compose returned no value');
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
  /**
   * Through the egress gateway, a failed answer's error message as workspace-key ciphertext (it is
   * never opened here): carried whole in an API answer, the answer step re-encrypts it for the
   * caller (CEK), whose client opens it. See SealedGraphError.
   */
  sealedErrorMessage?: string;
}

/**
 * A Graph call that failed through the egress gateway: its error message, which the backend
 * cannot read, as workspace-key ciphertext (`sealedMessage`). `message` holds the status only.
 */
export class SealedGraphError extends Error {
  constructor(
    readonly status: number,
    readonly sealedMessage: string,
  ) {
    super(`${status}`);
    this.name = 'SealedGraphError';
  }
}

/**
 * The fields a Graph answer's callers read, per answer (GATEWAY_ANSWER_KINDS), and the fact each
 * is read as: through the egress gateway they come back encrypted and the encryption service reads
 * them (ids as tokens, the upload session as an https link).
 */
const GRAPH_ANSWER_FIELDS = {
  'outlook-draft': { id: 'token', internetMessageId: 'token', conversationId: 'token' },
  'outlook-upload-session': { uploadUrl: 'httpsUrl' },
} as const satisfies Record<string, Record<string, 'token' | 'httpsUrl'>>;

export type GraphAnswerKind = keyof typeof GRAPH_ANSWER_FIELDS;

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
  /** The answer's fields the caller reads (json()), when it reads any. */
  answer?: GraphAnswerKind;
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

  // Through the egress gateway every string of the answer comes back encrypted for the lane: it is
  // never opened here. A failure's message (extractGraphErrorMessage's: `error.message`, or the
  // whole answer when it is not JSON) comes back under the workspace's key, for the caller's
  // client; the fields a success is read for come back as facts.
  if (!ok) {
    const errorMessage =
      parsed && typeof parsed === 'object' ? (parsed as { error?: { message?: unknown } }).error?.message : parsed;
    const opened = await openGatewayAnswer('outlook-error', { message: errorMessage }, {}, {
      workspaceId: params.workspaceId,
      operation: params.operation,
    });
    return {
      ok,
      status: response.status,
      text: async () => '',
      json: async () => null,
      ...(opened.stored.message ? { sealedErrorMessage: opened.stored.message } : {}),
    };
  }
  if (!params.answer) {
    return { ok, status: response.status, text: async () => '', json: async () => null };
  }
  const fields: Record<string, 'token' | 'httpsUrl'> = GRAPH_ANSWER_FIELDS[params.answer];
  const answer = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>;
  const opened = await openGatewayAnswer(
    params.answer,
    Object.fromEntries(Object.keys(fields).map((field) => [field, answer[field]])),
    Object.fromEntries(Object.entries(fields).map(([field, fact]) => [field, [fact]])),
    { workspaceId: params.workspaceId, operation: params.operation },
  );
  const values: Record<string, unknown> = {};
  for (const [field, fact] of Object.entries(fields)) {
    const value = opened.facts[field]?.[fact];
    if (typeof value === 'string') values[field] = value;
  }
  return { ok, status: response.status, text: async () => JSON.stringify(values), json: async () => values };
}

/** The workspace of a desk mailbox (ExternalSource), for the keys its sealed mail is built under. */
export async function workspaceIdOfSource(sourceId: string): Promise<string | undefined> {
  const source = await db.externalSource.findUnique({ where: { id: sourceId }, select: { workspaceId: true } });
  return source?.workspaceId;
}
