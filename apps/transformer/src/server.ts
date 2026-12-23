// The transformer: runs `runExtractors` (facts) and `runComposeTemplate` (values the backend stores
// but cannot build) and `runFileTransform` (a file's plaintext, streamed) from @xyne/transform on plaintext the encryption service has just decrypted
// (its TRANSFORMER_URL), and extracts a decrypted file's text chunks for indexing (@xyne/file-extract:
// the pure parsers only, no OCR). No DB, no outbound calls, no persistence, and request text is never logged.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { timingSafeEqual, createHash } from 'node:crypto';
import { FileTransformRejected, forgetParsedGmailMessage, runComposeTemplate, runExtractors, runFileTransform } from '@xyne/transform';
import { EXTRACTORS, isComposeTemplateName, type ExtractorName, type ExtractorParams } from '@xyne/spec';
import { extractFile } from '@xyne/file-extract';
import { packExtract } from '@xyne/transform/utils/brain/answer';
import { brainExtract, isBrainExtractProfile } from '@xyne/transform/utils/brain/extract';
import { toText } from '@xyne/transform/utils/brain/source';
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
  /**
   * JSON limit of the file routes, in bytes (`FILE_JSON_LIMIT_MB`, default 64, at least 10): the
   * /compose-batch body (a mail carries its attachments as base64, so a 25 MB attachment needs
   * about 34 MB) and /transform-file's inputs frame. The encryption service uses the same env.
   */
  fileJsonLimit?: number;
};

/** Same 10 MB cap as the encryption service's JSON bodies. */
const MAX_BODY_BYTES = 10 * 1024 * 1024;
/** Default FILE_JSON_LIMIT_MB. */
const DEFAULT_FILE_JSON_MB = 64;
/** A file sent to /extract-file: above the encryption service's 100 MB indexing limit. */
const MAX_FILE_BYTES = 128 * 1024 * 1024;
/** A Brain file: an upload is at most 1 MB, a long call's transcript a few. The rest of the service waits while one is read. */
const MAX_BRAIN_FILE_BYTES = 5 * 1024 * 1024;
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
  const brainHashKey = secrets.BRAIN_HASH_KEY ?? env.BRAIN_HASH_KEY ?? '';
  if (brainHashKey && !/^[0-9a-f]{64}$/i.test(brainHashKey)) throw new Error('BRAIN_HASH_KEY must be 64 hex characters');
  const rawLimit = env.FILE_JSON_LIMIT_MB ?? String(DEFAULT_FILE_JSON_MB);
  const limitMb = Number(rawLimit);
  if (!Number.isInteger(limitMb) || limitMb < 10) {
    throw new Error(`FILE_JSON_LIMIT_MB must be an integer of at least 10, got "${rawLimit}"`);
  }
  return { port, s2sKey, fileJsonLimit: limitMb * 1024 * 1024, ...(brainHashKey ? { brainHashKey } : {}) };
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

function readBody(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<string> {
  return readBytes(req, limit).then((bytes) => bytes.toString('utf8'));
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
      raw = await readBody(req, config.fileJsonLimit ?? DEFAULT_FILE_JSON_MB * 1024 * 1024);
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
    let bytes: Buffer;
    try {
      bytes = await readBytes(req, MAX_FILE_BYTES);
    } catch {
      sendJson(res, 413, { error: 'Payload too large' });
      res.on('finish', () => req.destroy());
      return;
    }
    if (bytes.length === 0) {
      badRequest(res, 'body must be the file bytes');
      return;
    }
    // The name travels base64-encoded (it may not be ASCII); it and the text are never logged or answered.
    const fileName = Buffer.from(String(req.headers['x-file-name'] ?? ''), 'base64').toString('utf8') || 'file';
    const mimeType = String(req.headers['x-mime-type'] ?? '');
    const requestedProfile = req.headers['x-extract-profile'];
    // A Brain file (brain-thing, brain-event, brain-source, brain-task): its index data, all written text in
    // `chunks` for the encryption service to seal, the rest checked (@xyne/transform utils/brain/answer.ts).
    if (isBrainExtractProfile(requestedProfile)) {
      try {
        if (bytes.length > MAX_BRAIN_FILE_BYTES) throw new Error('the file is too large for a Brain');
        const converted = toText(fileName, bytes);
        if (!converted) throw new Error('not a text or Markdown file');
        sendJson(res, 200, packExtract(requestedProfile, brainExtract(requestedProfile, fileName, converted.text)));
      } catch (err) {
        console.error(JSON.stringify({ level: 'warn', message: 'brain extract failed', profile: requestedProfile, error: err instanceof Error ? err.name : 'unknown', bytes: bytes.length }));
        badRequest(res, 'the brain file could not be extracted');
      }
      return;
    }
    const profile = requestedProfile === TEXT_PROFILE ? TEXT_PROFILE : undefined;
    try {
      const result = await extractFile(bytes, 'extract-file', profile ? { fileName, mimeType, profile } : { fileName, mimeType });
      sendJson(res, 200, { ...result });
    } catch (err) {
      console.error(JSON.stringify({ level: 'warn', message: 'extract-file failed', error: err instanceof Error ? err.name : 'unknown', bytes: bytes.length }));
      badRequest(res, 'the file could not be extracted');
    }
    return;
  }

  if (path === '/transform-file' && req.method === 'POST') {
    await transformFile(config, req, res);
    return;
  }

  sendJson(res, 404, { error: 'Not found' });
}

/** A header's single string value; anything else is absent. */
function headerString(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/**
 * The inputs frame at the start of a /transform-file body (a 4-byte big-endian length, then that
 * many bytes of JSON), and the rest of the body: the file's plaintext, still streamed.
 */
async function splitInputsFrame(
  req: IncomingMessage,
  limit: number,
): Promise<{ inputs: unknown; rest: AsyncIterable<Uint8Array> } | 'too-large' | 'missing'> {
  const source = (req as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]();
  let buf = Buffer.alloc(0);
  const fill = async (n: number): Promise<boolean> => {
    while (buf.length < n) {
      const next = await source.next();
      if (next.done) return false;
      buf = Buffer.concat([buf, Buffer.from(next.value)]);
    }
    return true;
  };
  if (!(await fill(4))) return 'missing';
  const length = buf.readUInt32BE(0);
  if (length > limit) return 'too-large';
  if (!(await fill(4 + length))) return 'missing';
  const inputs: unknown = JSON.parse(buf.subarray(4, 4 + length).toString('utf8'));
  const head = buf.subarray(4 + length);
  const rest = (async function* () {
    if (head.length > 0) yield new Uint8Array(head);
    for (;;) {
      const next = await source.next();
      if (next.done) return;
      yield next.value;
    }
  })();
  return { inputs, rest };
}

/**
 * POST /transform-file: `x-transform` the transform's name; the body is its inputs frame (a 4-byte
 * big-endian length, then a JSON object, at most FILE_JSON_LIMIT_MB) followed by the file's
 * decrypted plaintext (streamed, never held whole). The inputs are in the body, not a header, so
 * they can be of any size.
 * Answers the transform's JSON, or its bytes under its own Content-Type. A refused transform
 * (unknown name, bad inputs) is a 400 naming no content.
 */
async function transformFile(config: TransformerConfig, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const name = headerString(req.headers['x-transform']);
  if (!name) {
    badRequest(res, 'x-transform is required');
    return;
  }
  let split: Awaited<ReturnType<typeof splitInputsFrame>>;
  try {
    split = await splitInputsFrame(req, config.fileJsonLimit ?? DEFAULT_FILE_JSON_MB * 1024 * 1024);
  } catch {
    badRequest(res, 'transform inputs must be JSON (an object)');
    return;
  }
  if (split === 'too-large') {
    sendJson(res, 413, { error: 'Payload too large' });
    res.on('finish', () => req.destroy());
    return;
  }
  if (split === 'missing') {
    badRequest(res, 'transform inputs are missing');
    return;
  }
  const { inputs, rest } = split;
  if (typeof inputs !== 'object' || inputs === null || Array.isArray(inputs)) {
    badRequest(res, 'transform inputs must be JSON (an object)');
    return;
  }
  let answer: Awaited<ReturnType<typeof runFileTransform>>;
  try {
    answer = await runFileTransform(name, rest, inputs as Record<string, unknown>);
  } catch (error) {
    if (error instanceof FileTransformRejected) {
      badRequest(res, error.message);
      return;
    }
    throw error;
  }
  if ('json' in answer) {
    sendJson(res, 200, answer.json);
    return;
  }
  res.writeHead(200, { 'content-type': answer.contentType, 'content-length': answer.bytes.byteLength });
  res.end(answer.bytes);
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
