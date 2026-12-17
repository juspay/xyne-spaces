/** biome-ignore-all lint/suspicious/noConsole: standalone server process; its logs are the container's output. */
// Desk mock server: a fake Gmail API for the Xyne Desk automation suite.
//
// It runs as its own container in docker-compose.test.yml. The backend has no
// mock code for sending mail: in the test stack GMAIL_API_BASE_URL points the
// backend's real Gmail client here, so a reply or compose goes through the same
// code as production and lands in this server instead of Google.
//
// Gmail endpoints (the subset the backend calls when it sends mail):
//   POST /gmail/v1/users/:userId/messages/send   store the mail, answer like Gmail
//   GET  /gmail/v1/users/:userId/messages/:id    a sent mail's headers, for threading
//
// Test endpoints (for the Gauge steps):
//   GET    /__mock/gmail/sent?threadId=&from=    mails sent, oldest first
//   DELETE /__mock/gmail/sent?threadId=&from=    forget matching mails
//   GET    /__mock/health
//
// No dependencies and no build: Node runs this file directly (type stripping).

import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

const PORT = Number.parseInt(process.env.PORT ?? '4010', 10);
// Bounded so a long CI run cannot grow memory without limit; oldest go first.
const MAX_STORED_MAILS = 1000;

interface SentMail {
  id: string;
  threadId: string;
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

const sentMails: SentMail[] = [];

const gmailId = (): string => randomBytes(8).toString('hex');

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

type ParsedMail = Omit<SentMail, 'id' | 'threadId' | 'kind' | 'status' | 'createdAt'>;

function parseRawMail(raw: string): ParsedMail {
  const text = Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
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
// HTTP
// ---------------------------------------------------------------------------

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function gmailError(res: ServerResponse, status: number, message: string): void {
  sendJson(res, status, {
    error: { code: status, message, status: status === 404 ? 'NOT_FOUND' : 'INVALID_ARGUMENT' },
  });
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  if (chunks.length === 0) return {};
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
}

function matchesFilter(mail: SentMail, url: URL): boolean {
  const threadId = url.searchParams.get('threadId');
  const from = url.searchParams.get('from');
  if (threadId && mail.threadId !== threadId) return false;
  if (from && mail.from.toLowerCase() !== from.toLowerCase()) return false;
  return true;
}

async function handleSend(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readJsonBody(req);
  if (typeof body.raw !== 'string' || body.raw.length === 0) {
    gmailError(res, 400, "'raw' RFC822 payload message string is required");
    return;
  }
  const requestedThreadId =
    typeof body.threadId === 'string' && body.threadId ? body.threadId : undefined;
  const id = gmailId();

  sentMails.push({
    id,
    // Gmail starts a new thread with the first message's id.
    threadId: requestedThreadId ?? id,
    // A send into an existing thread is a reply; one that starts a thread is a new mail.
    kind: requestedThreadId ? 'reply' : 'compose',
    status: 'sent',
    ...parseRawMail(body.raw),
    createdAt: new Date().toISOString(),
  });
  if (sentMails.length > MAX_STORED_MAILS) {
    sentMails.splice(0, sentMails.length - MAX_STORED_MAILS);
  }

  sendJson(res, 200, { id, threadId: requestedThreadId ?? id, labelIds: ['SENT'] });
}

function handleGetMessage(res: ServerResponse, messageId: string): void {
  const mail = sentMails.find((candidate) => candidate.id === messageId);
  if (!mail) {
    gmailError(res, 404, 'Requested entity was not found.');
    return;
  }
  sendJson(res, 200, {
    id: mail.id,
    threadId: mail.threadId,
    labelIds: ['SENT'],
    payload: { headers: [{ name: 'Message-Id', value: mail.messageIdHeader }] },
  });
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

async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://desk-mock-server');
  const path = url.pathname;

  if (req.method === 'GET' && path === '/__mock/health') {
    sendJson(res, 200, { ok: true, sentMails: sentMails.length });
    return;
  }
  if (path === '/__mock/gmail/sent' && handleSentMails(req, res, url)) return;

  if (req.method === 'POST' && /^\/gmail\/v1\/users\/[^/]+\/messages\/send$/.test(path)) {
    await handleSend(req, res);
    return;
  }
  const message = /^\/gmail\/v1\/users\/[^/]+\/messages\/([^/]+)$/.exec(path);
  if (req.method === 'GET' && message) {
    handleGetMessage(res, decodeURIComponent(message[1]));
    return;
  }

  gmailError(res, 404, `Desk mock server has no ${req.method} ${path}`);
}

const server = createServer((req, res) => {
  route(req, res).catch((error: unknown) => {
    console.error('[desk-mock-server] request failed', error);
    gmailError(res, 400, error instanceof Error ? error.message : String(error));
  });
});

server.listen(PORT, () => {
  console.log(`[desk-mock-server] fake Gmail API listening on :${PORT}`);
});

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
