// The transformer: runs `runExtractors` (facts) and `runComposeTemplate` (values the backend stores
// but cannot build) from @xyne/transform on plaintext the encryption service has just decrypted
// (its TRANSFORMER_URL), and extracts a decrypted file's text chunks for indexing (@xyne/file-extract:
// the pure parsers only, no OCR). No DB, no outbound calls, no persistence, and request text is never logged.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { timingSafeEqual, createHash } from 'node:crypto';
import { forgetParsedGmailMessage, runComposeTemplate, runExtractors } from '@xyne/transform';
import { EXTRACTORS, isComposeTemplateName, type ExtractorName, type ExtractorParams } from '@xyne/spec';
import { FileParseError, FileParser, type ParseLimits } from './fileParser.js';
import type { KmsSecrets } from './kmsSecrets.js';

export type TransformerConfig = {
  port: number;
  /** Every request but /health must send it as `x-s2s-key`: the encryption service's TRANSFORMER_S2S_KEY. */
  s2sKey: string;
  /**
   * BRAIN_HASH_KEY, 32 random bytes as hex: what a Brain's page names, people and task text are hashed under for the backend.
   * Only the transformer has it, so nobody else can hash a guess. Changing it changes every page and task id. Without it the
   * Brain's requests fail; nothing else needs it.
   */
  brainHashKey?: string;
};

/** Same 10 MB cap as the encryption service's JSON bodies. */
const MAX_BODY_BYTES = 10 * 1024 * 1024;
/** A file sent to /extract-file: above the encryption service's 100 MB indexing limit. */
const MAX_FILE_BYTES = 128 * 1024 * 1024;

/** `secrets`: what loadKmsSecrets() decrypted; it wins over env (plaintext env is for local runs). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, secrets: KmsSecrets = {}): TransformerConfig {
  const rawPort = env.TRANSFORMER_PORT ?? '3014';
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`TRANSFORMER_PORT must be a valid port, got "${rawPort}"`);
  }
  const s2sKey = secrets.TRANSFORMER_S2S_KEY ?? env.TRANSFORMER_S2S_KEY ?? '';
  if (!s2sKey) throw new Error('TRANSFORMER_S2S_KEY is required');
  const brainHashKey = secrets.BRAIN_HASH_KEY ?? env.BRAIN_HASH_KEY ?? '';
  if (brainHashKey && !/^[0-9a-f]{64}$/i.test(brainHashKey)) throw new Error('BRAIN_HASH_KEY must be 64 hex characters');
  return { port, s2sKey, ...(brainHashKey ? { brainHashKey } : {}) };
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

function readBody(req: IncomingMessage): Promise<string> {
  return readBytes(req, MAX_BODY_BYTES).then((bytes) => bytes.toString('utf8'));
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

type ExtractItem = { text: string; extractors: ExtractorName[]; params?: ExtractorParams };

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

/** `{ text, extractors, params? }` or an error message for the 400. `params`: public inputs a fact needs besides the text. */
function parseExtractItem(body: Record<string, unknown>): ExtractItem | string {
  const { text, extractors, params } = body;
  if (params !== undefined && (typeof params !== 'object' || params === null || Array.isArray(params))) return 'params must be an object';
  if (typeof text !== 'string') return 'text must be a string';
  if (!Array.isArray(extractors) || !extractors.every((e): e is string => typeof e === 'string')) {
    return 'extractors must be an array of strings';
  }
  const unknown = extractors.find((e) => !KNOWN.has(e));
  if (unknown !== undefined) return `unknown extractor "${unknown}" (known: ${EXTRACTORS.join(', ')})`;
  return { text, extractors: extractors as ExtractorName[], ...(params ? { params: params as ExtractorParams } : {}) };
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

/** POST /extract-file: the file is read and parsed once it is its turn (FileParser). */
async function extractFile(parser: FileParser, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (res.destroyed) return; // the caller stopped waiting
  let bytes: Buffer;
  try {
    bytes = await readBytes(req, MAX_FILE_BYTES);
  } catch {
    sendJson(res, 413, { error: 'Payload too large' });
    res.on('finish', () => req.destroy());
    return;
  }
  const size = bytes.length;
  if (size === 0) {
    badRequest(res, 'body must be the file bytes');
    return;
  }
  // The name travels base64-encoded (it may not be ASCII); it and the text are never logged or answered.
  const fileName = Buffer.from(String(req.headers['x-file-name'] ?? ''), 'base64').toString('utf8') || 'file';
  const mimeType = String(req.headers['x-mime-type'] ?? '');
  const profile = req.headers['x-extract-profile'];
  const startedAt = Date.now();
  try {
    const json = await parser.parse({ bytes, fileName, mimeType, ...(typeof profile === 'string' ? { profile } : {}) });
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': json.byteLength });
    res.end(json);
  } catch (err) {
    if (!(err instanceof FileParseError)) throw err;
    console.error(JSON.stringify({ level: 'warn', message: 'extract-file failed', reason: err.reason, mimeType, profile, bytes: size, ms: Date.now() - startedAt }));
    badRequest(res, 'the file could not be extracted');
  }
}

async function handle(config: TransformerConfig, parser: FileParser, req: IncomingMessage, res: ServerResponse): Promise<void> {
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

  if (path === '/extract-batch' && req.method === 'POST') {
    let raw: string;
    try {
      raw = await readBody(req);
    } catch {
      sendJson(res, 413, { error: 'Payload too large' });
      res.on('finish', () => req.destroy());
      return;
    }
    const body = parseJsonObject(raw);
    if (typeof body === 'string') {
      badRequest(res, body);
      return;
    }
    const items = parseBatchRequest(body);
    if (!Array.isArray(items)) {
      sendJson(res, 400, { error: 'Bad request', ...items });
      return;
    }
    try {
      sendJson(res, 200, { results: items.map(({ text, extractors, params }) => runExtractors(text, extractors, params)) });
    } finally {
      // A Gmail message's parse is kept for this request only.
      forgetParsedGmailMessage();
    }
    return;
  }

  if (path === '/compose-batch' && req.method === 'POST') {
    let raw: string;
    try {
      raw = await readBody(req);
    } catch {
      sendJson(res, 413, { error: 'Payload too large' });
      res.on('finish', () => req.destroy());
      return;
    }
    const body = parseJsonObject(raw);
    if (typeof body === 'string') {
      badRequest(res, body);
      return;
    }
    if (!Array.isArray(body.items)) {
      badRequest(res, 'items must be an array');
      return;
    }
    const results: string[] = [];
    try {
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
    } finally {
      // A Gmail message's parse is kept for this request (its batch) only.
      forgetParsedGmailMessage();
    }
    sendJson(res, 200, { results });
    return;
  }

  if (path === '/extract-file' && req.method === 'POST') {
    if (parser.isFull()) {
      res.setHeader('retry-after', '30');
      sendJson(res, 503, { error: 'Too many files waiting to be parsed' });
      res.on('finish', () => req.destroy());
      return;
    }
    await parser.inTurn(() => extractFile(parser, req, res));
    return;
  }

  sendJson(res, 404, { error: 'Not found' });
}

export function createTransformerServer(config: TransformerConfig, limits?: ParseLimits): Server {
  const parser = new FileParser(config.brainHashKey ? { brainHashKey: config.brainHashKey } : {}, limits);
  const server = createServer((req, res) => {
    handle(config, parser, req, res).catch((err: unknown) => {
      // The message comes from our own code or the extractors, never echoes the text.
      console.error(JSON.stringify({ level: 'error', message: 'transform failed', error: err instanceof Error ? err.name : 'unknown' }));
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal server error' });
      else res.end();
    });
  });
  server.on('close', () => parser.close());
  return server;
}
