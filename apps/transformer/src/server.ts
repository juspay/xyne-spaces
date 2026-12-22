// The transformer: runs `runExtractors` (facts) and `runComposeTemplate` (values the backend stores
// but cannot build) from @xyne/transform on plaintext the encryption service has just decrypted
// (its TRANSFORMER_URL), and extracts a decrypted file's text chunks for indexing (@xyne/file-extract:
// the pure parsers only, no OCR). No DB, no outbound calls, no persistence, and request text is never logged.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { timingSafeEqual, createHash } from 'node:crypto';
import { runComposeTemplate, runExtractors } from '@xyne/transform';
import { EXTRACTORS, isComposeTemplateName, type ExtractorName } from '@xyne/spec';
import { extractFile } from '@xyne/file-extract';
import type { KmsSecrets } from './kmsSecrets.js';
import { TransitKeys, TransitError, open, parseOwnKeys, parsePeerKeys, parseTransitKeyHeader, seal, unframeFile, TRANSIT_KEY_HEADER, type FileMeta } from './transit.js';

export type TransformerConfig = {
  port: number;
  /** Every request but /health must send it as `x-s2s-key`: the encryption service's TRANSFORMER_S2S_KEY. */
  s2sKey: string;
  /** This service's transit key pairs and the encryption service's pinned keys; see transit.ts. */
  transit: TransitKeys;
};

/** Same 10 MB cap as the encryption service's JSON bodies. */
const MAX_BODY_BYTES = 10 * 1024 * 1024;
/** A file sent to /extract-file: above the encryption service's 100 MB indexing limit. */
const MAX_FILE_BYTES = 128 * 1024 * 1024;
/** `x-extract-profile: text` chunks a file as plain text whatever its type (transcripts, canvases). */
const TEXT_PROFILE = 'text';

/** `secrets`: what loadKmsSecrets() decrypted; it wins over env (plaintext env is for local runs). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, secrets: KmsSecrets = {}): TransformerConfig {
  const rawPort = env.TRANSFORMER_PORT ?? '3014';
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`TRANSFORMER_PORT must be a valid port, got "${rawPort}"`);
  }
  const s2sKey = secrets.TRANSFORMER_S2S_KEY ?? env.TRANSFORMER_S2S_KEY ?? '';
  if (!s2sKey) throw new Error('TRANSFORMER_S2S_KEY is required');
  // Sealing needs both halves: our key pairs (a KMS secret) and their pinned public keys. Half of
  // it configured is a mistake, not "sealing off" - it would answer in plaintext without a word.
  const own = parseOwnKeys(secrets.TRANSFORMER_TRANSIT_KEYS ?? env.TRANSFORMER_TRANSIT_KEYS ?? '');
  const peers = parsePeerKeys(env.TRANSFORMER_TRANSIT_PEER_KEYS ?? '');
  if (own.length > 0 !== peers.length > 0) {
    throw new Error('TRANSFORMER_TRANSIT_KEYS and TRANSFORMER_TRANSIT_PEER_KEYS must be set together');
  }
  const required = (env.TRANSFORMER_REQUIRE_TRANSIT ?? '').trim() === 'true';
  if (required && own.length === 0) {
    throw new Error('TRANSFORMER_REQUIRE_TRANSIT needs TRANSFORMER_TRANSIT_KEYS and TRANSFORMER_TRANSIT_PEER_KEYS');
  }
  return { port, s2sKey, transit: new TransitKeys({ own, peers, required }) };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload) });
  res.end(payload);
}

function badRequest(res: ServerResponse, message: string): void {
  sendJson(res, 400, { error: 'Bad request', message });
}

function constantTimeEquals(value: string, expected: string): boolean {
  const a = createHash('sha256').update(value).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/**
 * A 200 answer: sealed under the request's key when it was sealed, plain JSON otherwise. Errors stay
 * plain JSON whatever the request - the encryption service reads their `message` and `index` to tell
 * a 400 from a 502, and none of them ever carries the request's text.
 */
function sendResult(res: ServerResponse, transitKey: Buffer | null, body: unknown): void {
  if (!transitKey) {
    sendJson(res, 200, body);
    return;
  }
  const sealed = seal(transitKey, Buffer.from(JSON.stringify(body), 'utf8'));
  res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': sealed.length });
  res.end(sealed);
}

/** The request's plaintext: opened when the request was sealed, the bytes as sent otherwise. */
function openBody(transitKey: Buffer | null, raw: Buffer): Buffer {
  return transitKey ? open(transitKey, raw) : raw;
}

function readBytes(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        // The caller answers 413 first and then destroys the socket.
        req.removeAllListeners('data');
        reject(new Error('request entity too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const KNOWN = new Set<string>(EXTRACTORS);

type ExtractItem = { text: string; extractors: ExtractorName[] };

function parseJsonObject(raw: string): Record<string, unknown> | string {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return 'body must be JSON';
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return 'body must be an object';
  return body as Record<string, unknown>;
}

/** `{ text, extractors }` or an error message for the 400. */
function parseExtractItem(body: Record<string, unknown>): ExtractItem | string {
  const { text, extractors } = body;
  if (typeof text !== 'string') return 'text must be a string';
  if (!Array.isArray(extractors) || !extractors.every((e): e is string => typeof e === 'string')) {
    return 'extractors must be an array of strings';
  }
  const unknown = extractors.find((e) => !KNOWN.has(e));
  if (unknown !== undefined) return `unknown extractor "${unknown}" (known: ${EXTRACTORS.join(', ')})`;
  return { text, extractors: extractors as ExtractorName[] };
}

/** `{ items: [{ text, extractors }] }`, or the 400's message and the bad item's index. */
function parseBatchRequest(body: Record<string, unknown>): ExtractItem[] | { message: string; index?: number } {
  if (!Array.isArray(body.items)) return { message: 'items must be an array' };
  const parsed: ExtractItem[] = [];
  for (const [index, item] of body.items.entries()) {
    const one =
      typeof item === 'object' && item !== null && !Array.isArray(item)
        ? parseExtractItem(item as Record<string, unknown>)
        : 'must be an object';
    if (typeof one === 'string') return { message: `items[${index}]: ${one}`, index };
    parsed.push(one);
  }
  return parsed;
}

async function handle(config: TransformerConfig, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const path = (req.url ?? '/').split('?')[0];

  if (path === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
    sendJson(res, 200, { ok: true });
    return;
  }

  const provided = req.headers['x-s2s-key'];
  if (typeof provided !== 'string' || !provided || !constantTimeEquals(provided, config.s2sKey)) {
    sendJson(res, 401, { error: 'Unauthorized' });
    return;
  }

  // A sealed request names the two key versions it was sealed under (see transit.ts) and its answer
  // goes back under the same key, so a caller re-pointed at another host can neither read what it
  // was sent nor forge what comes back. Without the header the request is plaintext, which only a
  // transformer that does not require transit still accepts.
  const ref = parseTransitKeyHeader(req.headers[TRANSIT_KEY_HEADER]);
  let transitKey: Buffer | null = null;
  if (ref) {
    if (!config.transit.configured) {
      badRequest(res, 'this transformer has no transit keys configured');
      return;
    }
    try {
      transitKey = config.transit.key(ref);
    } catch (err) {
      badRequest(res, err instanceof TransitError ? err.message : 'the transit key could not be derived');
      return;
    }
  } else if (config.transit.required) {
    badRequest(res, `requests must be sealed (${TRANSIT_KEY_HEADER})`);
    return;
  }

  if (path === '/extract-batch' && req.method === 'POST') {
    let raw: Buffer;
    try {
      raw = await readBytes(req, MAX_BODY_BYTES);
    } catch {
      sendJson(res, 413, { error: 'Payload too large' });
      res.on('finish', () => req.destroy());
      return;
    }
    let text: string;
    try {
      text = openBody(transitKey, raw).toString('utf8');
    } catch {
      badRequest(res, 'the sealed body does not open');
      return;
    }
    const body = parseJsonObject(text);
    if (typeof body === 'string') {
      badRequest(res, body);
      return;
    }
    const items = parseBatchRequest(body);
    if (!Array.isArray(items)) {
      sendJson(res, 400, { error: 'Bad request', ...items });
      return;
    }
    sendResult(res, transitKey, { results: items.map(({ text, extractors }) => runExtractors(text, extractors)) });
    return;
  }

  if (path === '/compose-batch' && req.method === 'POST') {
    let raw: Buffer;
    try {
      raw = await readBytes(req, MAX_BODY_BYTES);
    } catch {
      sendJson(res, 413, { error: 'Payload too large' });
      res.on('finish', () => req.destroy());
      return;
    }
    let text: string;
    try {
      text = openBody(transitKey, raw).toString('utf8');
    } catch {
      badRequest(res, 'the sealed body does not open');
      return;
    }
    const body = parseJsonObject(text);
    if (typeof body === 'string') {
      badRequest(res, body);
      return;
    }
    if (!Array.isArray(body.items)) {
      badRequest(res, 'items must be an array');
      return;
    }
    const results: string[] = [];
    for (const [index, item] of body.items.entries()) {
      const { template, inputs } = (item ?? {}) as { template?: unknown; inputs?: unknown };
      if (!isComposeTemplateName(template)) {
        sendJson(res, 400, { error: 'Bad request', message: `items[${index}]: unknown compose template`, index });
        return;
      }
      try {
        results.push(await runComposeTemplate(template, inputs));
      } catch {
        // Never the error itself: a validation message can quote the input.
        sendJson(res, 400, { error: 'Bad request', message: `items[${index}]: inputs do not match template ${template}`, index });
        return;
      }
    }
    sendResult(res, transitKey, { results });
    return;
  }

  if (path === '/extract-file' && req.method === 'POST') {
    let raw: Buffer;
    try {
      raw = await readBytes(req, MAX_FILE_BYTES);
    } catch {
      sendJson(res, 413, { error: 'Payload too large' });
      res.on('finish', () => req.destroy());
      return;
    }
    // Sealed, the name and type are the file's own data, so they are framed inside the envelope
    // instead of travelling as headers. Unsealed they are the headers they always were: the name
    // base64-encoded (it may not be ASCII). Neither it nor the text is ever logged or answered.
    let bytes: Buffer;
    let meta: FileMeta;
    if (transitKey) {
      try {
        const framed = unframeFile(open(transitKey, raw));
        ({ bytes } = framed);
        meta = framed.meta;
      } catch {
        badRequest(res, 'the sealed body does not open');
        return;
      }
    } else {
      bytes = raw;
      meta = {
        fileName: Buffer.from(String(req.headers['x-file-name'] ?? ''), 'base64').toString('utf8'),
        mimeType: String(req.headers['x-mime-type'] ?? ''),
        profile: req.headers['x-extract-profile'] === TEXT_PROFILE ? TEXT_PROFILE : undefined,
      };
    }
    if (bytes.length === 0) {
      badRequest(res, 'body must be the file bytes');
      return;
    }
    const fileName = meta.fileName || 'file';
    const mimeType = meta.mimeType;
    const profile = meta.profile === TEXT_PROFILE ? TEXT_PROFILE : undefined;
    try {
      const result = await extractFile(bytes, 'extract-file', profile ? { fileName, mimeType, profile } : { fileName, mimeType });
      sendResult(res, transitKey, { ...result });
    } catch (err) {
      console.error(JSON.stringify({ level: 'warn', message: 'extract-file failed', error: err instanceof Error ? err.name : 'unknown', bytes: bytes.length }));
      badRequest(res, 'the file could not be extracted');
    }
    return;
  }

  sendJson(res, 404, { error: 'Not found' });
}

export function createTransformerServer(config: TransformerConfig): Server {
  return createServer((req, res) => {
    handle(config, req, res).catch((err: unknown) => {
      // The message comes from our own code or the extractors, never echoes the text.
      console.error(JSON.stringify({ level: 'error', message: 'transform failed', error: err instanceof Error ? err.name : 'unknown' }));
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal server error' });
      else res.end();
    });
  });
}
