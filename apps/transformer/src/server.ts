// The transformer: runs `runExtractors` (facts) and `runComposeTemplate` (values the backend stores
// but cannot build) from @xyne/transform on plaintext the encryption service has just decrypted
// (its TRANSFORMER_URL). No DB, no outbound calls, no persistence, and request text is never logged.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { timingSafeEqual, createHash } from 'node:crypto';
import { runComposeTemplate, runExtractors } from '@xyne/transform';
import { EXTRACTORS, isComposeTemplateName, type ExtractorName } from '@xyne/spec';

export type TransformerConfig = {
  port: number;
  /** Every request but /health must send it as `x-s2s-key`: the encryption service's TRANSFORMER_S2S_KEY. */
  s2sKey: string;
};

/** Same 10 MB cap as the encryption service's JSON bodies. */
const MAX_BODY_BYTES = 10 * 1024 * 1024;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): TransformerConfig {
  const rawPort = env.TRANSFORMER_PORT ?? '3014';
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`TRANSFORMER_PORT must be a valid port, got "${rawPort}"`);
  }
  const s2sKey = env.TRANSFORMER_S2S_KEY ?? '';
  if (!s2sKey) throw new Error('TRANSFORMER_S2S_KEY is required');
  return { port, s2sKey };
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
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        // The caller answers 413 first and then destroys the socket.
        req.removeAllListeners('data');
        reject(new Error('request entity too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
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
    sendJson(res, 200, { results: items.map(({ text, extractors }) => runExtractors(text, extractors)) });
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
    sendJson(res, 200, { results });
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
