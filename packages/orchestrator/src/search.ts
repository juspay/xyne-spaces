import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';

/**
 * One Vespa search request, as the backend builds it, and its answer as Vespa gives it. `encryptedSummaries`: the caller
 * sent `X-Vespa-Summaries: encrypted`, asking for the hits from the encrypted twins.
 */
export type SearchFn = (request: object, options: { encryptedSummaries: boolean }) => Promise<unknown>;

export interface SearchServerOptions {
  port: number;
  /** Bearer token callers must send; the server refuses to start without one. */
  token: string;
  search: SearchFn;
  logError: (message: string, error: unknown) => void;
  /** Largest request body accepted, in bytes (default 1 MiB). */
  maxBodyBytes?: number;
}

/** An error whose status the server answers with; its message is safe to return (it never quotes the query). */
export class SearchError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Largest request body accepted, in bytes, when the options name none. */
const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
const BEARER_PREFIX = 'Bearer ';
/** The request header asking for a search's hits from the encrypted twins, with ENCRYPTED_SUMMARIES. */
const SUMMARIES_HEADER = 'x-vespa-summaries';
const ENCRYPTED_SUMMARIES = 'encrypted';

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > limit) {
        reject(new SearchError(413, 'request too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sameToken(given: string, expected: string): boolean {
  const givenBytes = Buffer.from(given);
  const expectedBytes = Buffer.from(expected);
  if (givenBytes.length !== expectedBytes.length) {
    return false;
  }
  return timingSafeEqual(givenBytes, expectedBytes);
}

function isAuthorized(req: IncomingMessage, token: string): boolean {
  const header = req.headers.authorization ?? '';
  if (!header.startsWith(BEARER_PREFIX)) {
    return false;
  }
  const given = header.slice(BEARER_PREFIX.length).trim();
  return sameToken(given, token);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** The request body as a JSON object, or a 400. */
function parseSearchRequest(raw: string): object {
  let request: unknown;
  try {
    request = JSON.parse(raw);
  } catch {
    throw new SearchError(400, 'body must be JSON');
  }
  const isObject = Boolean(request) && typeof request === 'object' && !Array.isArray(request);
  if (!isObject) {
    throw new SearchError(400, 'body must be a JSON object');
  }
  return request as object;
}

/**
 * The orchestrator's search entry: `POST /search` with the Vespa search request as JSON, answered with Vespa's
 * answer, so searches, like writes, reach Vespa only through the orchestrator. `GET /healthz` reports `{ ok, served }`.
 * The query is plaintext: it is never logged, and errors carry only a status and a fixed message.
 */
export function startSearchServer(options: SearchServerOptions): Server {
  if (!options.token) {
    throw new Error('the orchestrator search server needs a token');
  }
  const limit = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  let served = 0;

  async function handleSearch(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const raw = await readBody(req, limit);
      const request = parseSearchRequest(raw);
      const encryptedSummaries = req.headers[SUMMARIES_HEADER] === ENCRYPTED_SUMMARIES;
      const answer = await options.search(request, { encryptedSummaries });
      served++;
      sendJson(res, 200, answer);
    } catch (error) {
      if (error instanceof SearchError) {
        sendJson(res, error.status, { error: error.message });
        return;
      }
      const errorName = error instanceof Error ? error.name : 'unknown';
      options.logError('[orchestrator] search failed', errorName);
      sendJson(res, 502, { error: 'search failed' });
    }
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method === 'GET' && req.url === '/healthz') {
      sendJson(res, 200, { ok: true, served });
      return;
    }
    if (req.method !== 'POST' || req.url !== '/search') {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    if (!isAuthorized(req, options.token)) {
      sendJson(res, 401, { error: 'unauthorized' });
      return;
    }
    await handleSearch(req, res);
  }

  const server = createServer(handleRequest);
  server.listen(options.port, '0.0.0.0');
  return server;
}
