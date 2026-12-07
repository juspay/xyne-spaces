/**
 * Builds one RFC 5322 mail message (what Gmail's `users.messages.send` takes as `raw`), moved here
 * from the backend's nodemailer MailComposer calls so the `mailMime` compose template can build it
 * next to the plaintext. It follows MailComposer's output: the same headers in the same order, the
 * same part tree (mixed > alternative > related), the same transfer-encoding choice, and Bcc left
 * out of the headers as MailComposer does. Everything MailComposer made up at random (boundaries,
 * Message-ID, Date) is an input here, so the same inputs always give the same message.
 *
 * Pure and synchronous, without Node's Buffer: it runs in the backend and in the encryption
 * service's template runner.
 */

export interface MailMimeAttachment {
  /** File name; left out of the headers for an inline (cid) part, as the desk sender did. */
  name: string;
  contentType: string;
  /** The bytes: base64 (binary files), or text sent as UTF-8. */
  content: { base64: string } | { text: string };
  cid?: string;
}

export interface MailMimeInput {
  from: string;
  to: string[];
  cc?: string[];
  replyTo?: string;
  inReplyTo?: string;
  references?: string;
  subject: string;
  html: string;
  text?: string;
  attachments?: MailMimeAttachment[];
  /** Random hex made by the caller; the boundaries are built from it. */
  boundaryKey: string;
  /** Random id (a UUID) made by the caller; the Message-ID is `<messageId@<from's domain>>`. */
  messageId: string;
  /** The Date header, epoch milliseconds. */
  date: number;
}

const CRLF = '\r\n';

/**
 * A header value on one line: every line break becomes a space, as nodemailer's MailComposer does
 * (without it a value such as `Hi\r\nBcc: x@y.z` would start a header of its own).
 */
const oneLine = (value: string): string => value.replace(/\r?\n|\r/g, ' ');

function utf8Bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Standard base64 of bytes. */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  if (i < bytes.length) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=') + '=';
  }
  return out;
}

/** Base64 of a text's UTF-8 bytes. */
export function textToBase64(text: string): string {
  return bytesToBase64(utf8Bytes(text));
}

/** Base64url without padding, as Gmail's `raw` takes it. */
export function toBase64Url(base64: string): string {
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function wrapBase64(base64: string): string {
  const clean = base64.replace(/\s+/g, '');
  const lines: string[] = [];
  for (let i = 0; i < clean.length; i += 76) lines.push(clean.slice(i, i + 76));
  return lines.join(CRLF);
}

const NOT_PLAIN = /[\x00-\x08\x0b\x0c\x0e-\x1f\u0080-\uFFFF]/;
const NOT_PLAIN_PARAM = /[\x00-\x1f\x7f"\u0080-\uFFFF]/;

/** MailComposer's choice: Q when there are more latin letters than binary/unicode symbols, else B. */
function textEncoding(value: string): 'Q' | 'B' {
  let nonLatin = 0;
  let latin = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if ((code >= 0x00 && code <= 0x08) || code === 0x0b || code === 0x0c || (code >= 0x0e && code <= 0x1f) || code >= 0x80) nonLatin++;
    else if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) latin++;
  }
  return nonLatin < latin ? 'Q' : 'B';
}

/** The UTF-8 bytes of each character, so an encoded word never splits one. */
function charBytes(value: string): Uint8Array[] {
  return Array.from(value, (ch) => utf8Bytes(ch));
}

const hex = (byte: number) => '=' + byte.toString(16).toUpperCase().padStart(2, '0');

/** RFC 2047 encoded words of at most `maxLength` characters each, wrapper included (MailComposer's limit). */
function encodeWords(value: string, maxLength = 52): string[] {
  const encoding = textEncoding(value);
  // The `=?UTF-8?X?` … `?=` wrapper takes 12 of them; B counts whole 3-byte groups.
  const qLength = maxLength - 12;
  const bBytes = Math.max(3, ((qLength - (qLength % 4)) / 4) * 3);
  const words: string[] = [];
  if (encoding === 'Q') {
    let current = '';
    for (const bytes of charBytes(value)) {
      let piece = '';
      for (const byte of bytes) {
        const ch = String.fromCharCode(byte);
        piece += byte === 0x20 ? '_' : /[A-Za-z0-9!*+\-/]/.test(ch) && byte < 0x80 ? ch : hex(byte);
      }
      if (current && current.length + piece.length > qLength) {
        words.push(current);
        current = '';
      }
      current += piece;
    }
    if (current) words.push(current);
    return words.map((word) => `=?UTF-8?Q?${word}?=`);
  }
  // B: whole characters, at most maxLength base64 characters per word.
  let chunk: number[] = [];
  const flush = () => {
    if (chunk.length) words.push(`=?UTF-8?B?${bytesToBase64(Uint8Array.from(chunk))}?=`);
    chunk = [];
  };
  for (const bytes of charBytes(value)) {
    if (chunk.length && chunk.length + bytes.length > bBytes) flush();
    chunk.push(...bytes);
  }
  flush();
  return words;
}

/** A header text value: as is when it is plain ASCII, else encoded words folded onto lines. */
function headerText(raw: string): string {
  const value = oneLine(raw);
  if (!NOT_PLAIN.test(value)) return value;
  return encodeWords(value).join(CRLF + ' ');
}

/** `"Name" <a@b>` as MailComposer writes it: the name bare when it needs no quotes, encoded when not ASCII. */
function addressHeader(raw: string): string {
  const value = oneLine(raw);
  const match = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(value);
  if (!match || !match[1]) return value.trim();
  const [, name, address] = match;
  if (NOT_PLAIN.test(name)) return `${encodeWords(name).join(' ')} <${address}>`;
  const display = /^[\w ]*$/.test(name) ? name : `"${name.replace(/["\\]/g, '\\$&')}"`;
  return `${display} <${address}>`;
}

function domainOf(rawFrom: string): string {
  const from = oneLine(rawFrom);
  const address = /<([^>]+)>/.exec(from)?.[1] ?? from;
  return address.split('@').pop()?.trim() || 'localhost';
}

/** Quoted-printable (RFC 2045) with soft breaks at 76 characters. */
function quotedPrintable(text: string): string {
  const lines = text.replace(/\r?\n/g, '\n').split('\n');
  const encodedLines = lines.map((line) => {
    let out = '';
    let current = '';
    const pieces: string[] = [];
    const bytes = utf8Bytes(line);
    for (let i = 0; i < bytes.length; i++) {
      const byte = bytes[i];
      const last = i === bytes.length - 1;
      const plain = (byte >= 33 && byte <= 126 && byte !== 61) || ((byte === 32 || byte === 9) && !last);
      pieces.push(plain ? String.fromCharCode(byte) : hex(byte));
    }
    for (const piece of pieces) {
      if (current.length + piece.length > 75) {
        out += current + '=' + CRLF;
        current = '';
      }
      current += piece;
    }
    return out + current;
  });
  return encodedLines.join(CRLF);
}

type Part = { headers: [string, string][]; body: string } | { headers: [string, string][]; type: string; params: string; children: Part[] };

function textPart(contentType: string, value: string): Part {
  const plain = !NOT_PLAIN.test(value) && !new RegExp('^.{77,}', 'm').test(value);
  const encoding = plain ? '7bit' : textEncoding(value) === 'Q' ? 'quoted-printable' : 'base64';
  const body = plain ? value.replace(/\r?\n/g, CRLF) : encoding === 'quoted-printable' ? quotedPrintable(value) : wrapBase64(textToBase64(value));
  return { headers: [['Content-Type', `${contentType}; charset=utf-8`], ['Content-Transfer-Encoding', encoding]], body };
}

/** A file name as a `name=` parameter: bare when safe, quoted when it needs quotes, an encoded word when not ASCII. */
function nameParam(name: string): string {
  if (NOT_PLAIN_PARAM.test(name) || name.includes('=?')) return `"${encodeWords(name).join(' ')}"`;
  return /[\s'"\\;:/=(),<>@[\]?]|^-/.test(name) ? JSON.stringify(name) : name;
}

/** The `filename` parameter: RFC 2231 (`filename*0*=utf-8''…`) when not plain ASCII. */
function filenameParam(name: string): string {
  if (NOT_PLAIN_PARAM.test(name) || name.includes('=?')) {
    const encoded = Array.from(utf8Bytes(name), (byte) => {
      const ch = String.fromCharCode(byte);
      return byte < 0x80 && /[A-Za-z0-9!#$&+\-.^_`|~]/.test(ch) ? ch : '%' + byte.toString(16).toUpperCase().padStart(2, '0');
    }).join('');
    return `filename*0*=utf-8''${encoded}`;
  }
  return `filename=${/[\s'"\\;:/=(),<>@[\]?]|^-/.test(name) ? JSON.stringify(name) : name}`;
}

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/html': 'html',
  'text/calendar': 'ics',
  'text/markdown': 'md',
};

function attachmentPart(attachment: MailMimeAttachment, index: number): Part {
  // MailComposer names an inline part it was given no file name for `attachment-<n>.<ext>`.
  const name = attachment.cid ? `attachment-${index}.${EXTENSIONS[attachment.contentType.toLowerCase()] ?? 'bin'}` : attachment.name;
  const headers: [string, string][] = [['Content-Type', `${oneLine(attachment.contentType)}; name=${nameParam(name)}`]];
  if (attachment.cid) {
    headers.push(['X-Attachment-ID', oneLine(attachment.cid)], ['Content-ID', `<${oneLine(attachment.cid)}>`]);
  }
  headers.push(['Content-Transfer-Encoding', 'base64'], ['Content-Disposition', `${attachment.cid ? 'inline' : 'attachment'}; ${filenameParam(name)}`]);
  const base64 = 'base64' in attachment.content ? attachment.content.base64 : textToBase64(attachment.content.text);
  return { headers, body: wrapBase64(base64) };
}

function renderPart(part: Part, boundaryFor: () => string): string {
  const head = (headers: [string, string][]) => headers.map(([key, value]) => `${key}: ${value}`).join(CRLF);
  if ('body' in part) return head(part.headers) + CRLF + CRLF + part.body;
  const boundary = boundaryFor();
  // Folded before the boundary when the line would pass 76 characters.
  const oneLine = `Content-Type: ${part.type};${part.params} boundary="${boundary}"`;
  const contentType = oneLine.length > 76 ? `Content-Type: ${part.type};${part.params}${CRLF} boundary="${boundary}"` : oneLine;
  const headers = part.headers.length ? head(part.headers) + CRLF : '';
  const children = part.children.map((child) => `--${boundary}${CRLF}${renderPart(child, boundaryFor)}${CRLF}`).join('');
  return headers + contentType + CRLF + CRLF + children + `--${boundary}--` + CRLF;
}

/** The whole message as text (CRLF line ends, ASCII only). */
export function buildMailMime(input: MailMimeInput): string {
  const attachments = input.attachments ?? [];
  const inline = attachments.map((a, i) => ({ a, i: i + 1 })).filter(({ a }) => a.cid);
  const files = attachments.map((a, i) => ({ a, i: i + 1 })).filter(({ a }) => !a.cid);

  let body: Part = textPart('text/html', input.html);
  if (inline.length) {
    body = { headers: [], type: 'multipart/related', params: ' type="text/html";', children: [body, ...inline.map(({ a, i }) => attachmentPart(a, i))] };
  }
  if (input.text) {
    body = { headers: [], type: 'multipart/alternative', params: '', children: [textPart('text/plain', input.text), body] };
  }
  if (files.length) {
    body = { headers: [], type: 'multipart/mixed', params: '', children: [body, ...files.map(({ a, i }) => attachmentPart(a, i))] };
  }

  const headers: [string, string][] = [['From', addressHeader(input.from)], ['To', input.to.map(addressHeader).join(', ')]];
  if (input.cc?.length) headers.push(['Cc', input.cc.map(addressHeader).join(', ')]);
  if (input.replyTo) headers.push(['Reply-To', addressHeader(input.replyTo)]);
  if (input.inReplyTo) headers.push(['In-Reply-To', oneLine(input.inReplyTo)]);
  if (input.references) headers.push(['References', oneLine(input.references)]);
  headers.push(['Subject', headerText(input.subject)], ['Message-ID', `<${input.messageId}@${domainOf(input.from)}>`]);

  let partNumber = 0;
  const boundaryFor = () => `--_NmP-${input.boundaryKey}-Part_${++partNumber}`;
  const date: [string, string] = ['Date', new Date(input.date).toUTCString().replace(/GMT/, '+0000')];
  const head = (list: [string, string][]) => list.map(([key, value]) => `${key}: ${value}`).join(CRLF);

  if ('body' in body) {
    // A single part: its transfer encoding sits before Date and its type last, as MailComposer orders them.
    const [contentType, transferEncoding] = body.headers;
    return head([...headers, transferEncoding, date, ['MIME-Version', '1.0'], contentType]) + CRLF + CRLF + body.body + CRLF;
  }
  return head([...headers, date, ['MIME-Version', '1.0']]) + CRLF + renderPart(body, boundaryFor);
}
