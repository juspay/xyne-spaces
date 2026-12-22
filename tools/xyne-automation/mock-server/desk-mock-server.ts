/** biome-ignore-all lint/suspicious/noConsole: standalone server process; its logs are the container's output. */
// Desk mock server: a fake Google (OAuth + Gmail API) and a fake Slack Web API for the
// Xyne Desk automation suite.
//
// It runs as its own container in docker-compose.test.yml. The backend has no mock
// code for mail or Slack: in the test stack GOOGLE_OAUTH_BASE_URL, GMAIL_API_BASE_URL and
// SLACK_API_BASE_URL point the backend's real clients here, so connecting a mailbox, reading
// new mail (poll mode), sending replies and reading Slack users all run the production code
// against this server.
//
// Each mailbox is identified by its OAuth token: the tokens this server issues carry
// the mailbox address, so a restart loses mail but never the mailbox a token is for.
// A token it did not issue (an old mock source) reads as an empty mailbox, never 401,
// so the poller does not disconnect those sources.
//
// Google OAuth (what the backend's connect flow calls):
//   GET  /o/oauth2/v2/auth            sign-in page; with ?email= it approves at once
//   GET  /o/oauth2/v2/auth/approve    the sign-in form's submit: back to redirect_uri with a code
//   POST /token                       code or refresh token -> tokens for the mailbox
//   POST /revoke
//
// Gmail API (what the backend calls for a mailbox):
//   GET  /gmail/v1/users/:u/profile
//   GET  /gmail/v1/users/:u/history?startHistoryId=
//   GET  /gmail/v1/users/:u/messages?q=after:N before:N
//   GET  /gmail/v1/users/:u/messages/:id
//   GET  /gmail/v1/users/:u/messages/:id/attachments/:attachmentId
//   POST /gmail/v1/users/:u/messages/send
//   POST /gmail/v1/users/:u/watch, /stop
//
// Test endpoints (for the Gauge steps):
//   POST   /__mock/gmail/deliver      { mailbox, messages: [...] }: new mail in a mailbox's inbox
//   POST   /__mock/gmail/redeliver    { mailbox, ids }: the same messages added to history again
//   POST   /__mock/gmail/fail         { mailbox, messageId, times? }: messages.get answers 500
//                                      `times` times (default 4); times 0 ends the failures
//   GET    /__mock/gmail/mailbox?email=   history position and how often it was read
//   GET    /__mock/gmail/sent?threadId=&from=    mails sent, oldest first
//   DELETE /__mock/gmail/sent?threadId=&from=    forget matching mails
//   GET    /__mock/health
//
// Slack Web API (what the Slack Desk calls, under /slack/api/<method>): auth.test, users.info,
// users.list, users.conversations, conversations.info, conversations.replies, usergroups.list,
// chat.postMessage. Test endpoints:
//   POST   /__mock/slack/users        { id, name, email }: a Slack user users.info answers
//   GET    /__mock/slack/messages?channel=   messages the backend posted, oldest first
//
// Mock distribution lists (a provider-side DL fan-out for the DL membership scenario; the
// backend is not involved):
//   POST   /__mock/dl/reset           forget every DL and DL inbox
//   POST   /__mock/dl                 { email }: create a DL
//   POST   /__mock/dl/members         { dlEmail, memberEmail }
//   DELETE /__mock/dl/members?dlEmail=&memberEmail=
//   POST   /__mock/dl/send            { dlEmail, from, subject, body }: a copy to each member
//   GET    /__mock/dl/inbox?email=    a member's DL mail, oldest first
//
// No dependencies and no build: Node runs this file directly (type stripping).

import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

const PORT = Number.parseInt(process.env.PORT ?? '4010', 10);
// Bounded so a long CI run cannot grow memory without limit; oldest go first.
const MAX_STORED_MAILS = 1000;
const MAX_MESSAGES_PER_MAILBOX = 2000;
// One poll's worth of the backend's Gmail retries (GMAIL_MAX_ATTEMPTS).
const DEFAULT_INJECTED_FAILURES = 4;
const MOCK_MESSAGE_ID_DOMAIN = 'desk-mock-server.test';

interface SentMail {
  id: string;
  threadId: string;
  mailbox: string;
  kind: 'reply' | 'compose';
  status: 'sent';
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  messageIdHeader: string;
  inReplyTo: string;
  attachmentCount: number;
  createdAt: string;
}

interface FoundParts {
  html?: string;
  text?: string;
  attachmentCount: number;
}

interface GmailHeader {
  name: string;
  value: string;
}

interface GmailPart {
  partId: string;
  mimeType: string;
  filename: string;
  headers: GmailHeader[];
  body: { size: number; data?: string; attachmentId?: string };
  parts?: GmailPart[];
}

interface StoredMessage {
  id: string;
  threadId: string;
  labelIds: string[];
  internalDate: number;
  historyId: number;
  payload: GmailPart;
  /** Attachment bytes by attachment id, base64url. */
  attachments: Map<string, string>;
}

interface HistoryRecord {
  id: number;
  messageId: string;
}

interface Mailbox {
  email: string;
  messages: Map<string, StoredMessage>;
  history: HistoryRecord[];
  /** How many times history.list was answered, and the history id the last one reached. */
  historyReads: number;
  readUpTo: number;
  /** messages.get failures still to answer, by message id. */
  failures: Map<string, number>;
}

const sentMails: SentMail[] = [];
const mailboxes = new Map<string, Mailbox>();
// Gmail history ids only grow; one counter for every mailbox keeps that true.
let lastHistoryId = 1000;

const gmailId = (): string => randomBytes(8).toString('hex');
const nextHistoryId = (): number => {
  lastHistoryId += 1;
  return lastHistoryId;
};

// ---------------------------------------------------------------------------
// Encoding helpers
// ---------------------------------------------------------------------------

function toBase64Url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url');
}

function fromBase64Url(value: string): string {
  return Buffer.from(value, 'base64url').toString('utf8');
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asStringList(value: unknown): string[] {
  if (typeof value === 'string') return value ? [value] : [];
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.length > 0)
    : [];
}

function isEmail(value: string): boolean {
  const at = value.indexOf('@');
  return at > 0 && at === value.lastIndexOf('@') && value.indexOf('.', at) > at + 1;
}

// ---------------------------------------------------------------------------
// Tokens: they carry the mailbox address, so no server-side session is needed.
// ---------------------------------------------------------------------------

const ACCESS_PREFIX = 'fake-access.';
const REFRESH_PREFIX = 'fake-refresh.';
const CODE_PREFIX = 'fake-code.';

function issueCode(email: string): string {
  return `${CODE_PREFIX}${toBase64Url(email)}.${gmailId()}`;
}

function emailFromToken(token: string, prefix: string): string | undefined {
  if (!token.startsWith(prefix)) return undefined;
  const email = fromBase64Url(token.slice(prefix.length).split('.')[0] ?? '').toLowerCase();
  return isEmail(email) ? email : undefined;
}

function tokensFor(email: string, withRefreshToken: boolean): Record<string, unknown> {
  return {
    access_token: `${ACCESS_PREFIX}${toBase64Url(email)}.${gmailId()}`,
    ...(withRefreshToken && { refresh_token: `${REFRESH_PREFIX}${toBase64Url(email)}` }),
    expires_in: 3600,
    token_type: 'Bearer',
    scope: 'https://www.googleapis.com/auth/gmail.modify',
  };
}

function getMailbox(email: string): Mailbox {
  const key = email.toLowerCase();
  let mailbox = mailboxes.get(key);
  if (!mailbox) {
    mailbox = {
      email: key,
      messages: new Map(),
      history: [],
      historyReads: 0,
      readUpTo: 0,
      failures: new Map(),
    };
    mailboxes.set(key, mailbox);
  }
  return mailbox;
}

/** The mailbox a Gmail request is for: the address in its bearer token, else one keyed by the token. */
function mailboxOfRequest(req: IncomingMessage): Mailbox {
  const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '').trim();
  return getMailbox(emailFromToken(token, ACCESS_PREFIX) ?? `unknown-token:${token || 'none'}`);
}

// ---------------------------------------------------------------------------
// MIME parsing: enough for what the backend's mail builder writes (RFC 5322
// headers, RFC 2047 encoded words, multipart, base64 and quoted-printable).
// ---------------------------------------------------------------------------

function decodeQuotedPrintable(text: string): string {
  const bytes: number[] = [];
  const unfolded = text.replace(/=\r?\n/g, '');
  for (let i = 0; i < unfolded.length; i += 1) {
    const hex = unfolded.slice(i + 1, i + 3);
    if (unfolded[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(hex)) {
      bytes.push(Number.parseInt(hex, 16));
      i += 2;
    } else {
      bytes.push(...Buffer.from(unfolded[i], 'utf8'));
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function decodeEncodedWords(value: string): string {
  return value
    .replace(/\?=\s+=\?/g, '?==?')
    .replace(
      /=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g,
      (_match, _charset, encoding: string, text: string) =>
        encoding.toUpperCase() === 'B'
          ? Buffer.from(text, 'base64').toString('utf8')
          : decodeQuotedPrintable(text.replace(/_/g, ' '))
    );
}

function splitHeadAndBody(text: string): { head: string; body: string } {
  const match = /\r?\n\r?\n/.exec(text);
  if (!match) return { head: text, body: '' };
  return { head: text.slice(0, match.index), body: text.slice(match.index + match[0].length) };
}

function parseHeaders(head: string): Map<string, string> {
  const headers = new Map<string, string>();
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon > 0) {
      headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
    }
  }
  return headers;
}

function headerParam(value: string, name: string): string | undefined {
  const match = new RegExp(`(?:^|;)\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i').exec(value);
  return match ? (match[1] ?? match[2]) : undefined;
}

/** Splits an address list on commas outside quotes and keeps the bare addresses. */
function parseAddressList(value: string): string[] {
  if (!value) return [];
  const parts: string[] = [];
  let current = '';
  let quoted = false;
  for (const char of value) {
    if (char === '"') quoted = !quoted;
    if (char === ',' && !quoted) {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts
    .map((part) => {
      const angle = /<([^<>]+)>/.exec(part);
      return (angle ? angle[1] : part).trim();
    })
    .filter(Boolean);
}

function decodePartBody(body: string, transferEncoding: string | undefined): string {
  switch ((transferEncoding ?? '').toLowerCase()) {
    case 'base64':
      return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
    case 'quoted-printable':
      return decodeQuotedPrintable(body);
    default:
      return body;
  }
}

/** Walks a MIME part: collects the html/text bodies and counts attachments. */
function walkPart(text: string, found: FoundParts): void {
  const { head, body } = splitHeadAndBody(text);
  const headers = parseHeaders(head);
  const contentType = headers.get('content-type') ?? 'text/plain';
  const mediaType = contentType.split(';')[0].trim().toLowerCase();

  if (mediaType.startsWith('multipart/')) {
    const boundary = headerParam(contentType, 'boundary');
    if (!boundary) return;
    for (const child of body.split(`--${boundary}`).slice(1)) {
      if (child.startsWith('--')) break; // the closing boundary
      walkPart(child.replace(/^\r?\n/, ''), found);
    }
    return;
  }

  const disposition = headers.get('content-disposition') ?? '';
  if (/^(attachment|inline)\b/i.test(disposition) || headers.has('content-id')) {
    found.attachmentCount += 1;
    return;
  }
  const decoded = decodePartBody(body, headers.get('content-transfer-encoding')).replace(
    /\r?\n$/,
    ''
  );
  if (mediaType === 'text/html' && found.html === undefined) found.html = decoded;
  if (mediaType === 'text/plain' && found.text === undefined) found.text = decoded;
}

type ParsedMail = Omit<SentMail, 'id' | 'threadId' | 'mailbox' | 'kind' | 'status' | 'createdAt'>;

function parseRawMail(raw: string): ParsedMail {
  const text = fromBase64Url(raw);
  const headers = parseHeaders(splitHeadAndBody(text).head);
  const found: FoundParts = { attachmentCount: 0 };
  walkPart(text, found);

  const header = (name: string): string => decodeEncodedWords(headers.get(name) ?? '');
  return {
    from: parseAddressList(header('from'))[0] ?? '',
    to: parseAddressList(header('to')),
    cc: parseAddressList(header('cc')),
    // Bcc is never written into the message, so Gmail (and this server) cannot see it.
    bcc: [],
    subject: header('subject'),
    body: found.html ?? found.text ?? '',
    messageIdHeader: headers.get('message-id') ?? '',
    inReplyTo: headers.get('in-reply-to') ?? '',
    attachmentCount: found.attachmentCount,
  };
}

// ---------------------------------------------------------------------------
// Gmail message payloads, built the way Gmail answers format=full
// ---------------------------------------------------------------------------

interface IncomingAttachment {
  filename: string;
  mimetype: string;
  size: number;
}

interface IncomingMail {
  id?: string;
  threadId?: string;
  from: string;
  to: string[];
  cc: string[];
  replyTo: string[];
  subject: string;
  body: string;
  html: boolean;
  messageIdHeader?: string;
  inReplyTo?: string;
  attachments: IncomingAttachment[];
}

function readIncomingAttachments(value: unknown): IncomingAttachment[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const record = item as Record<string, unknown>;
    const filename = asString(record.filename).trim();
    if (!filename) return [];
    const size =
      typeof record.size === 'number' && Number.isFinite(record.size)
        ? Math.max(1, Math.trunc(record.size))
        : 128;
    return [{ filename, mimetype: asString(record.mimetype) || 'text/plain', size }];
  });
}

function readIncomingMail(value: unknown): IncomingMail {
  const record = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const from = asString(record.from).trim();
  const to = asStringList(record.to);
  if (!isEmail(from) || to.length === 0) {
    throw new Error('Each message needs a valid from and at least one to address');
  }
  return {
    id: asString(record.id) || undefined,
    threadId: asString(record.threadId) || undefined,
    from,
    to,
    cc: asStringList(record.cc),
    replyTo: asStringList(record.replyTo),
    subject: asString(record.subject),
    body: asString(record.body),
    html: record.html === true,
    messageIdHeader: asString(record.messageIdHeader) || undefined,
    inReplyTo: asString(record.inReplyTo) || undefined,
    attachments: readIncomingAttachments(record.attachments),
  };
}

function textPart(partId: string, mimeType: string, text: string): GmailPart {
  const data = Buffer.from(text, 'utf8');
  return {
    partId,
    mimeType,
    filename: '',
    headers: [{ name: 'Content-Type', value: `${mimeType}; charset="UTF-8"` }],
    body: { size: data.length, data: toBase64Url(data) },
  };
}

function buildMessage(mail: IncomingMail, labelIds: string[]): StoredMessage {
  const id = mail.id ?? gmailId();
  const attachments = new Map<string, string>();
  const headers: GmailHeader[] = [
    { name: 'From', value: mail.from },
    { name: 'To', value: mail.to.join(', ') },
    ...(mail.cc.length > 0 ? [{ name: 'Cc', value: mail.cc.join(', ') }] : []),
    ...(mail.replyTo.length > 0 ? [{ name: 'Reply-To', value: mail.replyTo.join(', ') }] : []),
    { name: 'Subject', value: mail.subject },
    { name: 'Date', value: new Date().toUTCString() },
    { name: 'Message-ID', value: mail.messageIdHeader ?? `<${id}@${MOCK_MESSAGE_ID_DOMAIN}>` },
    ...(mail.inReplyTo
      ? [
          { name: 'In-Reply-To', value: mail.inReplyTo },
          { name: 'References', value: mail.inReplyTo },
        ]
      : []),
  ];
  const bodyPart = textPart('0', mail.html ? 'text/html' : 'text/plain', mail.body);

  let payload: GmailPart;
  if (mail.attachments.length === 0) {
    payload = { ...bodyPart, partId: '', headers: [...headers, ...bodyPart.headers] };
  } else {
    const parts = [bodyPart];
    mail.attachments.forEach((attachment, index) => {
      const attachmentId = `att-${id}-${index}`;
      // Exactly `size` bytes, so the size the backend stores is the one the test asked for.
      attachments.set(attachmentId, toBase64Url(Buffer.alloc(attachment.size, 'x')));
      parts.push({
        partId: String(index + 1),
        mimeType: attachment.mimetype,
        filename: attachment.filename,
        headers: [
          { name: 'Content-Type', value: `${attachment.mimetype}; name="${attachment.filename}"` },
          {
            name: 'Content-Disposition',
            value: `attachment; filename="${attachment.filename}"`,
          },
        ],
        body: { size: attachment.size, attachmentId },
      });
    });
    payload = {
      partId: '',
      mimeType: 'multipart/mixed',
      filename: '',
      headers: [...headers, { name: 'Content-Type', value: 'multipart/mixed; boundary="mock"' }],
      body: { size: 0 },
      parts,
    };
  }

  return {
    id,
    threadId: mail.threadId ?? id,
    labelIds,
    internalDate: Date.now(),
    historyId: lastHistoryId,
    payload,
    attachments,
  };
}

function storeMessage(mailbox: Mailbox, message: StoredMessage): void {
  mailbox.messages.set(message.id, message);
  if (mailbox.messages.size > MAX_MESSAGES_PER_MAILBOX) {
    const oldest = mailbox.messages.keys().next().value;
    if (oldest !== undefined) mailbox.messages.delete(oldest);
  }
}

function addToHistory(mailbox: Mailbox, messageId: string): number {
  const id = nextHistoryId();
  mailbox.history.push({ id, messageId });
  if (mailbox.history.length > MAX_MESSAGES_PER_MAILBOX) mailbox.history.shift();
  return id;
}

function messageJson(message: StoredMessage): Record<string, unknown> {
  return {
    id: message.id,
    threadId: message.threadId,
    labelIds: message.labelIds,
    snippet: '',
    historyId: String(message.historyId),
    internalDate: String(message.internalDate),
    sizeEstimate: 1024,
    payload: message.payload,
  };
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function redirectTo(res: ServerResponse, location: string): void {
  res.writeHead(302, { Location: location });
  res.end();
}

function gmailError(res: ServerResponse, status: number, message: string): void {
  const reason: Record<number, string> = {
    400: 'INVALID_ARGUMENT',
    404: 'NOT_FOUND',
    500: 'INTERNAL',
  };
  sendJson(res, status, { error: { code: status, message, status: reason[status] ?? 'UNKNOWN' } });
}

async function readBodyText(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

/** A JSON or form-encoded body as a flat record. */
async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const text = await readBodyText(req);
  if (!text) return {};
  if ((req.headers['content-type'] ?? '').includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(text));
  }
  const parsed: unknown = JSON.parse(text);
  return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ---------------------------------------------------------------------------
// OAuth
// ---------------------------------------------------------------------------

function approve(res: ServerResponse, url: URL): void {
  const redirectUri = url.searchParams.get('redirect_uri') ?? '';
  const email = (url.searchParams.get('email') ?? '').trim().toLowerCase();
  if (!redirectUri) {
    sendJson(res, 400, { error: 'invalid_request', error_description: 'redirect_uri is required' });
    return;
  }
  if (!isEmail(email)) {
    sendJson(res, 400, {
      error: 'invalid_request',
      error_description: 'a valid email is required',
    });
    return;
  }
  const target = new URL(redirectUri);
  target.searchParams.set('code', issueCode(email));
  target.searchParams.set('state', url.searchParams.get('state') ?? '');
  target.searchParams.set('scope', url.searchParams.get('scope') ?? '');
  console.log(`[desk-mock-server] OAuth approved for ${email}`);
  redirectTo(res, target.toString());
}

/** The sign-in page: one address field (pre-filled from login_hint) and an Allow button. */
function signInPage(res: ServerResponse, url: URL): void {
  if (url.searchParams.has('email')) {
    approve(res, url);
    return;
  }
  const hidden = ['redirect_uri', 'state', 'scope']
    .map(
      (name) =>
        `<input type="hidden" name="${name}" value="${escapeHtml(url.searchParams.get(name) ?? '')}">`
    )
    .join('');
  const hint = escapeHtml(url.searchParams.get('login_hint') ?? '');
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Desk mock server - sign in</title></head>
<body>
  <main>
    <h1>Desk mock server</h1>
    <p>Test sign-in for a Desk mailbox. No real account is used.</p>
    <form method="get" action="/o/oauth2/v2/auth/approve">
      ${hidden}
      <label for="email">Mailbox address</label>
      <input id="email" name="email" type="email" value="${hint}" required data-testid="desk-mock-oauth-email">
      <button type="submit" data-testid="desk-mock-oauth-allow">Allow</button>
    </form>
  </main>
</body>
</html>`);
}

async function token(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readBody(req);
  const grantType = asString(body.grant_type);
  if (grantType === 'authorization_code') {
    const email = emailFromToken(asString(body.code), CODE_PREFIX);
    if (!email) {
      sendJson(res, 400, {
        error: 'invalid_grant',
        error_description: 'Unknown authorization code',
      });
      return;
    }
    getMailbox(email);
    sendJson(res, 200, tokensFor(email, true));
    return;
  }
  if (grantType === 'refresh_token') {
    const email = emailFromToken(asString(body.refresh_token), REFRESH_PREFIX);
    if (!email) {
      sendJson(res, 400, { error: 'invalid_grant', error_description: 'Unknown refresh token' });
      return;
    }
    sendJson(res, 200, tokensFor(email, false));
    return;
  }
  sendJson(res, 400, { error: 'unsupported_grant_type' });
}

// ---------------------------------------------------------------------------
// Gmail API
// ---------------------------------------------------------------------------

async function handleSend(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const mailbox = mailboxOfRequest(req);
  const body = await readBody(req);
  if (typeof body.raw !== 'string' || body.raw.length === 0) {
    gmailError(res, 400, "'raw' RFC822 payload message string is required");
    return;
  }
  const requestedThreadId =
    typeof body.threadId === 'string' && body.threadId ? body.threadId : undefined;
  const parsed = parseRawMail(body.raw);
  const id = gmailId();
  const threadId = requestedThreadId ?? id;

  sentMails.push({
    id,
    // Gmail starts a new thread with the first message's id.
    threadId,
    mailbox: mailbox.email,
    // A send into an existing thread is a reply; one that starts a thread is a new mail.
    kind: requestedThreadId ? 'reply' : 'compose',
    status: 'sent',
    ...parsed,
    createdAt: new Date().toISOString(),
  });
  if (sentMails.length > MAX_STORED_MAILS) {
    sentMails.splice(0, sentMails.length - MAX_STORED_MAILS);
  }

  // Kept in the sender's mailbox for threading lookups, but not added to its history:
  // the poller would hold its cursor on a fresh sent mail (SENT_SETTLE_MS) and slow the suite.
  storeMessage(
    mailbox,
    buildMessage(
      {
        id,
        threadId,
        from: parsed.from || mailbox.email,
        to: parsed.to.length > 0 ? parsed.to : [mailbox.email],
        cc: parsed.cc,
        replyTo: [],
        subject: parsed.subject,
        body: parsed.body,
        html: true,
        messageIdHeader: parsed.messageIdHeader || undefined,
        inReplyTo: parsed.inReplyTo || undefined,
        attachments: [],
      },
      ['SENT']
    )
  );

  sendJson(res, 200, { id, threadId, labelIds: ['SENT'] });
}

function handleProfile(req: IncomingMessage, res: ServerResponse): void {
  const mailbox = mailboxOfRequest(req);
  sendJson(res, 200, {
    emailAddress: mailbox.email,
    messagesTotal: mailbox.messages.size,
    threadsTotal: mailbox.messages.size,
    historyId: String(lastHistoryId),
  });
}

function handleHistory(req: IncomingMessage, res: ServerResponse, url: URL): void {
  const mailbox = mailboxOfRequest(req);
  const start = Number.parseInt(url.searchParams.get('startHistoryId') ?? '', 10);
  if (!Number.isFinite(start)) {
    gmailError(res, 400, 'startHistoryId is required');
    return;
  }
  const history = mailbox.history
    .filter((record) => record.id > start)
    .flatMap((record) => {
      const message = mailbox.messages.get(record.messageId);
      if (!message) return [];
      const ref = { id: message.id, threadId: message.threadId, labelIds: message.labelIds };
      return [{ id: String(record.id), messages: [ref], messagesAdded: [{ message: ref }] }];
    });
  mailbox.historyReads += 1;
  mailbox.readUpTo = Math.max(mailbox.readUpTo, lastHistoryId);
  sendJson(res, 200, { ...(history.length > 0 && { history }), historyId: String(lastHistoryId) });
}

/** messages.list with the date range the backend's manual fetch sends (after:N before:N, seconds). */
function handleList(req: IncomingMessage, res: ServerResponse, url: URL): void {
  const mailbox = mailboxOfRequest(req);
  const query = url.searchParams.get('q') ?? '';
  const after = /after:(\d+)/.exec(query);
  const before = /before:(\d+)/.exec(query);
  const messages = [...mailbox.messages.values()]
    .filter((message) => message.labelIds.includes('INBOX'))
    .filter((message) => !after || message.internalDate >= Number(after[1]) * 1000)
    .filter((message) => !before || message.internalDate < Number(before[1]) * 1000)
    .map((message) => ({ id: message.id, threadId: message.threadId }));
  sendJson(res, 200, { messages, resultSizeEstimate: messages.length });
}

function handleGetMessage(req: IncomingMessage, res: ServerResponse, messageId: string): void {
  const mailbox = mailboxOfRequest(req);
  const failuresLeft = mailbox.failures.get(messageId) ?? 0;
  if (failuresLeft > 0) {
    mailbox.failures.set(messageId, failuresLeft - 1);
    console.log(`[desk-mock-server] injected failure for ${messageId} (${failuresLeft - 1} left)`);
    gmailError(res, 500, 'Injected backend error');
    return;
  }
  const message = mailbox.messages.get(messageId);
  if (!message) {
    gmailError(res, 404, 'Requested entity was not found.');
    return;
  }
  sendJson(res, 200, messageJson(message));
}

function handleGetAttachment(
  req: IncomingMessage,
  res: ServerResponse,
  messageId: string,
  attachmentId: string
): void {
  const data = mailboxOfRequest(req).messages.get(messageId)?.attachments.get(attachmentId);
  if (!data) {
    gmailError(res, 404, 'Requested entity was not found.');
    return;
  }
  sendJson(res, 200, { attachmentId, size: Buffer.from(data, 'base64url').length, data });
}

async function routeGmail(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  rest: string
): Promise<void> {
  const method = req.method ?? 'GET';
  if (method === 'POST' && rest === 'messages/send') return handleSend(req, res);
  if (method === 'GET' && rest === 'profile') return handleProfile(req, res);
  if (method === 'GET' && rest === 'history') return handleHistory(req, res, url);
  if (method === 'GET' && rest === 'messages') return handleList(req, res, url);
  if (method === 'POST' && (rest === 'watch' || rest === 'stop')) {
    sendJson(res, 200, { historyId: String(lastHistoryId), expiration: String(Date.now() + 6e8) });
    return;
  }
  const attachment = /^messages\/([^/]+)\/attachments\/([^/]+)$/.exec(rest);
  if (method === 'GET' && attachment) {
    return handleGetAttachment(
      req,
      res,
      decodeURIComponent(attachment[1]),
      decodeURIComponent(attachment[2])
    );
  }
  const message = /^messages\/([^/]+)$/.exec(rest);
  if (method === 'GET' && message)
    return handleGetMessage(req, res, decodeURIComponent(message[1]));
  gmailError(res, 404, `Desk mock server has no ${method} gmail ${rest}`);
}

// ---------------------------------------------------------------------------
// Test endpoints
// ---------------------------------------------------------------------------

function requireMailbox(body: Record<string, unknown>): Mailbox {
  const email = asString(body.mailbox).trim().toLowerCase();
  if (!isEmail(email)) throw new Error('mailbox must be an email address');
  return getMailbox(email);
}

async function deliver(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readBody(req);
  const mailbox = requireMailbox(body);
  const incoming = Array.isArray(body.messages) ? body.messages.map(readIncomingMail) : [];
  if (incoming.length === 0) throw new Error('messages must hold at least one mail');

  const delivered = incoming.map((mail) => {
    nextHistoryId();
    const message = buildMessage(mail, ['INBOX', 'UNREAD']);
    storeMessage(mailbox, message);
    mailbox.history.push({ id: message.historyId, messageId: message.id });
    return { id: message.id, threadId: message.threadId };
  });
  console.log(`[desk-mock-server] delivered ${delivered.length} mail(s) to ${mailbox.email}`);
  sendJson(res, 200, { historyId: String(lastHistoryId), messages: delivered });
}

async function redeliver(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readBody(req);
  const mailbox = requireMailbox(body);
  const ids = asStringList(body.ids);
  const missing = ids.filter((id) => !mailbox.messages.has(id));
  if (ids.length === 0 || missing.length > 0) {
    throw new Error(`ids must name messages in ${mailbox.email}; unknown: ${missing.join(', ')}`);
  }
  for (const id of ids) addToHistory(mailbox, id);
  sendJson(res, 200, { historyId: String(lastHistoryId), redelivered: ids.length });
}

async function injectFailure(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readBody(req);
  const mailbox = requireMailbox(body);
  const messageId = asString(body.messageId);
  if (!messageId) throw new Error('messageId is required');
  if (body.times === 0) {
    mailbox.failures.delete(messageId);
    sendJson(res, 200, { messageId, times: 0 });
    return;
  }
  const times =
    typeof body.times === 'number' && body.times > 0
      ? Math.trunc(body.times)
      : DEFAULT_INJECTED_FAILURES;
  mailbox.failures.set(messageId, times);
  sendJson(res, 200, { messageId, times });
}

function mailboxStatus(res: ServerResponse, url: URL): void {
  const mailbox = getMailbox((url.searchParams.get('email') ?? '').trim());
  sendJson(res, 200, {
    email: mailbox.email,
    historyId: String(lastHistoryId),
    historyReads: mailbox.historyReads,
    readUpTo: String(mailbox.readUpTo),
    messages: mailbox.messages.size,
    failures: Object.fromEntries(mailbox.failures),
  });
}

function matchesFilter(mail: SentMail, url: URL): boolean {
  const threadId = url.searchParams.get('threadId');
  const from = url.searchParams.get('from');
  if (threadId && mail.threadId !== threadId) return false;
  if (from && mail.from.toLowerCase() !== from.toLowerCase()) return false;
  return true;
}

function handleSentMails(req: IncomingMessage, res: ServerResponse, url: URL): boolean {
  if (req.method === 'GET') {
    sendJson(res, 200, { sentMails: sentMails.filter((mail) => matchesFilter(mail, url)) });
    return true;
  }
  if (req.method === 'DELETE') {
    const before = sentMails.length;
    for (let i = sentMails.length - 1; i >= 0; i -= 1) {
      if (matchesFilter(sentMails[i], url)) sentMails.splice(i, 1);
    }
    sendJson(res, 200, { deleted: before - sentMails.length });
    return true;
  }
  return false;
}

async function routeMock(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  path: string
): Promise<boolean> {
  const method = req.method ?? 'GET';
  if (method === 'GET' && path === '/__mock/health') {
    sendJson(res, 200, { ok: true, sentMails: sentMails.length, mailboxes: mailboxes.size });
    return true;
  }
  if (path === '/__mock/gmail/sent') return handleSentMails(req, res, url);
  if (method === 'POST' && path === '/__mock/gmail/deliver') {
    await deliver(req, res);
    return true;
  }
  if (method === 'POST' && path === '/__mock/gmail/redeliver') {
    await redeliver(req, res);
    return true;
  }
  if (method === 'POST' && path === '/__mock/gmail/fail') {
    await injectFailure(req, res);
    return true;
  }
  if (method === 'GET' && path === '/__mock/gmail/mailbox') {
    mailboxStatus(res, url);
    return true;
  }
  if (method === 'POST' && path === '/__mock/slack/users') {
    await addSlackUser(req, res);
    return true;
  }
  if (method === 'GET' && path === '/__mock/slack/messages') {
    const channel = url.searchParams.get('channel');
    sendJson(res, 200, {
      messages: slackMessages.filter((message) => !channel || message.channel === channel),
    });
    return true;
  }
  if (path.startsWith('/__mock/dl')) return routeDl(req, res, url, path);
  return false;
}

// ---------------------------------------------------------------------------
// Slack Web API
// ---------------------------------------------------------------------------

const MOCK_SLACK_BOT_USER_ID = 'UMOCKBOT';
const MAX_DL_MEMBERS = 100;

interface SlackUser {
  id: string;
  name: string;
  email: string;
}

interface SlackPostedMessage {
  ts: string;
  channel: string;
  threadTs: string;
  text: string;
  createdAt: string;
}

const slackUsers = new Map<string, SlackUser>();
const slackMessages: SlackPostedMessage[] = [];
let lastSlackTs = 0;

/** A Slack message ts: seconds.micros, always increasing. */
function nextSlackTs(): string {
  lastSlackTs = Math.max(lastSlackTs + 1, Date.now() * 1000);
  return `${Math.floor(lastSlackTs / 1e6)}.${String(lastSlackTs % 1e6).padStart(6, '0')}`;
}

function slackUserJson(user: SlackUser): Record<string, unknown> {
  return {
    id: user.id,
    name: user.name,
    real_name: user.name,
    deleted: false,
    is_bot: false,
    profile: {
      real_name: user.name,
      display_name: user.name,
      email: user.email,
      image_72: '',
    },
  };
}

/** Slack's answer for a method: `{ ok: true, ... }` or `{ ok: false, error }`, always HTTP 200. */
function slackMethod(method: string, args: Record<string, unknown>): Record<string, unknown> {
  switch (method) {
    case 'auth.test':
      return {
        user_id: MOCK_SLACK_BOT_USER_ID,
        bot_id: 'BMOCKBOT',
        team_id: 'TMOCK',
        user: 'xyne',
      };
    case 'users.info': {
      const user = slackUsers.get(asString(args.user));
      return user ? { user: slackUserJson(user) } : { ok: false, error: 'user_not_found' };
    }
    case 'users.list':
      return {
        members: [...slackUsers.values()].map(slackUserJson),
        response_metadata: { next_cursor: '' },
      };
    case 'users.conversations':
      return { channels: [], response_metadata: { next_cursor: '' } };
    case 'conversations.info': {
      const channel = asString(args.channel);
      return { channel: { id: channel, name: `mock-${channel.toLowerCase()}`, is_private: false } };
    }
    case 'conversations.replies':
      return { messages: [], response_metadata: { next_cursor: '' } };
    case 'usergroups.list':
      return { usergroups: [] };
    case 'chat.postMessage': {
      const message: SlackPostedMessage = {
        ts: nextSlackTs(),
        channel: asString(args.channel),
        threadTs: asString(args.thread_ts),
        text: asString(args.text),
        createdAt: new Date().toISOString(),
      };
      slackMessages.push(message);
      if (slackMessages.length > MAX_STORED_MAILS) slackMessages.shift();
      return { channel: message.channel, ts: message.ts };
    }
    default:
      return { ok: false, error: 'unknown_method' };
  }
}

async function routeSlack(req: IncomingMessage, res: ServerResponse, url: URL, method: string) {
  // The Web API takes its arguments as a form or JSON body, or as a GET query.
  const args = { ...Object.fromEntries(url.searchParams), ...(await readBody(req)) };
  const answer = slackMethod(method, args);
  sendJson(res, 200, { ok: true, ...answer });
}

async function addSlackUser(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readBody(req);
  const user: SlackUser = {
    id: asString(body.id).trim(),
    name: asString(body.name).trim(),
    email: asString(body.email).trim().toLowerCase(),
  };
  if (!/^[UW][A-Z0-9]+$/.test(user.id) || !user.name || !isEmail(user.email)) {
    throw new Error('A Slack user needs an id (U...), a name and an email');
  }
  slackUsers.set(user.id, user);
  sendJson(res, 200, { user: slackUserJson(user) });
}

// ---------------------------------------------------------------------------
// Mock distribution lists
// ---------------------------------------------------------------------------

interface DlMail {
  id: string;
  dlEmail: string;
  from: string;
  to: string[];
  subject: string;
  body: string;
  createdAt: string;
}

const dlMembers = new Map<string, Set<string>>();
const dlInboxes = new Map<string, DlMail[]>();

function requireEmail(value: unknown, label: string): string {
  const email = asString(value).trim().toLowerCase();
  if (!isEmail(email)) throw new Error(`${label} must be an email address`);
  return email;
}

function dlJson(email: string): Record<string, unknown> {
  return { email, members: [...(dlMembers.get(email) ?? [])].sort() };
}

async function routeDl(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  path: string
): Promise<boolean> {
  const method = req.method ?? 'GET';
  if (method === 'POST' && path === '/__mock/dl/reset') {
    dlMembers.clear();
    dlInboxes.clear();
    sendJson(res, 200, { reset: true });
    return true;
  }
  if (method === 'POST' && path === '/__mock/dl') {
    const email = requireEmail((await readBody(req)).email, 'email');
    if (!dlMembers.has(email)) dlMembers.set(email, new Set());
    sendJson(res, 200, { dl: dlJson(email) });
    return true;
  }
  if (path === '/__mock/dl/members' && (method === 'POST' || method === 'DELETE')) {
    const source = method === 'POST' ? await readBody(req) : Object.fromEntries(url.searchParams);
    const dlEmail = requireEmail(source.dlEmail, 'dlEmail');
    const memberEmail = requireEmail(source.memberEmail, 'memberEmail');
    const members = dlMembers.get(dlEmail) ?? new Set<string>();
    if (method === 'DELETE') {
      members.delete(memberEmail);
    } else if (!members.has(memberEmail) && members.size >= MAX_DL_MEMBERS) {
      throw new Error(`A mock DL holds at most ${MAX_DL_MEMBERS} members`);
    } else {
      members.add(memberEmail);
    }
    dlMembers.set(dlEmail, members);
    sendJson(res, 200, { dl: dlJson(dlEmail) });
    return true;
  }
  if (method === 'POST' && path === '/__mock/dl/send') {
    const body = await readBody(req);
    const dlEmail = requireEmail(body.dlEmail, 'dlEmail');
    const members = [...(dlMembers.get(dlEmail) ?? [])].sort();
    if (members.length === 0) {
      sendJson(res, 404, { error: 'Mock DL not found or has no members' });
      return true;
    }
    const mail: DlMail = {
      id: `mock-dl-mail-${gmailId()}`,
      dlEmail,
      from: requireEmail(body.from, 'from'),
      to: members,
      subject: asString(body.subject),
      body: asString(body.body),
      createdAt: new Date().toISOString(),
    };
    for (const member of members) {
      const inbox = dlInboxes.get(member) ?? [];
      inbox.push(mail);
      if (inbox.length > MAX_STORED_MAILS) inbox.shift();
      dlInboxes.set(member, inbox);
    }
    sendJson(res, 200, { mail });
    return true;
  }
  if (method === 'GET' && path === '/__mock/dl/inbox') {
    const email = requireEmail(url.searchParams.get('email'), 'email');
    sendJson(res, 200, { inbox: dlInboxes.get(email) ?? [] });
    return true;
  }
  return false;
}

async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://desk-mock-server');
  const path = url.pathname;
  const method = req.method ?? 'GET';

  if (path.startsWith('/__mock/') && (await routeMock(req, res, url, path))) return;

  if (method === 'GET' && path === '/o/oauth2/v2/auth') return signInPage(res, url);
  if (method === 'GET' && path === '/o/oauth2/v2/auth/approve') return approve(res, url);
  if (method === 'POST' && path === '/token') return token(req, res);
  if (method === 'POST' && path === '/revoke') {
    sendJson(res, 200, {});
    return;
  }

  const gmail = /^\/gmail\/v1\/users\/[^/]+\/(.+)$/.exec(path);
  if (gmail) return routeGmail(req, res, url, gmail[1]);

  const slack = /^\/slack\/api\/([a-zA-Z.]+)$/.exec(path);
  if (slack) return routeSlack(req, res, url, slack[1]);

  gmailError(res, 404, `Desk mock server has no ${method} ${path}`);
}

const server = createServer((req, res) => {
  route(req, res).catch((error: unknown) => {
    console.error('[desk-mock-server] request failed', error);
    gmailError(res, 400, error instanceof Error ? error.message : String(error));
  });
});

server.listen(PORT, () => {
  console.log(
    `[desk-mock-server] fake Google OAuth, Gmail API and Slack API listening on :${PORT}`
  );
});

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
