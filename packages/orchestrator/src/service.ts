import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { IndexItem, IndexItemResult } from './types.js';
import { createRequestVerifier, SIGNATURE_HEADER, type CallerEntry, type OrchestratorRoute, type SignatureClaim } from './signature.js';

/**
 * One Vespa search request, as the backend builds it, and its answer as Vespa gives it. `encryptedSummaries`: the caller
 * sent `X-Vespa-Summaries: encrypted`, asking for the hits from the encrypted twins. `workspaceId`: the caller's
 * `X-Workspace-Id` header when it is a well-formed id, otherwise undefined. `scope`: the caller's `x-scope-token`, the
 * token the search runs with.
 */
export type SearchFn = (request: object, options: { encryptedSummaries: boolean; workspaceId?: string; scope?: string }) => Promise<unknown>;

/** Builds and writes a batch of documents to Vespa, one result per item in order. A failed item never fails the others. */
export type IndexFn = (items: IndexItem[]) => Promise<IndexItemResult[]>;

/** Reads one document by id, as Vespa's document API gives it; null when it does not exist. */
export type GetFn = (schema: string, docId: string) => Promise<unknown>;

export interface OrchestratorServerOptions {
  port: number;
  /** Bearer token taken on every route. The server refuses to start with neither it nor `callers`. */
  token?: string;
  /** The callers whose signed requests are taken, each with its public key and its routes (parseCallers). */
  callers?: Map<string, CallerEntry>;
  search: SearchFn;
  /** Serves POST /index when given. */
  index?: IndexFn;
  /** Serves POST /get when given. */
  get?: GetFn;
  logError: (message: string, error: unknown) => void;
  /** Largest search request body accepted, in bytes (default 1 MiB). */
  maxBodyBytes?: number;
  /** Largest index request body accepted, in bytes (default 128 MiB: a batch can hold a large file's chunks). */
  maxIndexBodyBytes?: number;
}

/** An error whose status the server answers with; its message is safe to return (it never quotes the query). */
export class SearchError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Largest request body accepted, in bytes, when the options name none. */
const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
const DEFAULT_MAX_INDEX_BODY_BYTES = 128 * 1024 * 1024;
/** Most documents one POST /index takes. */
const MAX_INDEX_ITEMS = 100;
const INDEX_OPERATIONS = new Set(['put', 'update', 'delete', 'build']);
/**
 * Two ways in for the same work: the normal flow (POST /index) and files (POST /index-files), so the slow file builds
 * (storage, extraction) have their own window on the worker and can be routed to their own pods.
 */
export const INDEX_PATH = '/index';
export const FILE_INDEX_PATH = '/index-files';
const BEARER_PREFIX = 'Bearer ';
/** The request header asking for a search's hits from the encrypted twins, with ENCRYPTED_SUMMARIES. */
const SUMMARIES_HEADER = 'x-vespa-summaries';
const WORKSPACE_HEADER = 'x-workspace-id';
/** The token the search runs with (the caller's scope token). */
const SCOPE_HEADER = 'x-scope-token';
const WORKSPACE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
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

function isAuthorized(req: IncomingMessage, token: string | undefined): boolean {
  if (!token) {
    return false;
  }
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

/** The body of a POST /index: `{ items: [...] }` with at most MAX_INDEX_ITEMS well-formed items, or a 400. */
function parseIndexRequest(raw: string): IndexItem[] {
  const request = parseSearchRequest(raw) as { items?: unknown };
  if (!Array.isArray(request.items) || request.items.length === 0 || request.items.length > MAX_INDEX_ITEMS) {
    throw new SearchError(400, `items must be an array of 1 to ${MAX_INDEX_ITEMS} documents`);
  }
  for (const item of request.items) {
    const { op, schema, docId, job } = (item ?? {}) as Partial<IndexItem> & { job?: unknown };
    const wellFormed = typeof op === 'string' && INDEX_OPERATIONS.has(op) && typeof schema === 'string' && typeof docId === 'string';
    if (!wellFormed) {
      throw new SearchError(400, 'each item needs op (put, update, delete or build), schema and docId');
    }
    if (op === 'build' && (typeof job !== 'object' || job === null)) {
      throw new SearchError(400, 'a build item needs its job');
    }
  }
  return request.items as IndexItem[];
}

/** The body of a POST /get: `{ schema, docId }`, or a 400. */
function parseGetRequest(raw: string): { schema: string; docId: string } {
  const { schema, docId } = parseSearchRequest(raw) as { schema?: unknown; docId?: unknown };
  if (typeof schema !== 'string' || typeof docId !== 'string') {
    throw new SearchError(400, 'schema and docId are required');
  }
  return { schema, docId };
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
 * The orchestrator, the one way into Vespa: `POST /search` with the Vespa search request as JSON, answered with
 * Vespa's answer, `POST /index` (normal flow) and `POST /index-files` (files) with a batch of items to build or write,
 * answered with one result per item, and `POST /get` with `{ schema, docId }`, answered with `{ document }` (null when
 * missing). `GET /healthz` reports `{ ok, served, indexed, indexedFiles }`. Bodies are never logged: a query is plaintext,
 * and errors carry only a status and a fixed message.
 *
 * A request is taken when it is signed by a listed caller for a route that caller may use (signature.ts), or carries
 * `token`.
 */
export function serveOrchestrator(options: OrchestratorServerOptions): Server {
  if (!options.token && !options.callers) {
    throw new Error('the orchestrator needs a token or a list of callers');
  }
  const verifier = options.callers ? createRequestVerifier(options.callers) : null;

  /** Checks a signed request's body once it is read: a 401 unless it is the body the caller signed for. */
  function checkSigned(claim: SignatureClaim | null, raw: string): void {
    if (claim && !verifier!.accept(claim, raw)) {
      throw new SearchError(401, 'unauthorized');
    }
  }
  const limit = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const indexLimit = options.maxIndexBodyBytes ?? DEFAULT_MAX_INDEX_BODY_BYTES;
  let served = 0;
  let indexed = 0;
  let indexedFiles = 0;

  async function handleSearch(req: IncomingMessage, res: ServerResponse, claim: SignatureClaim | null): Promise<void> {
    try {
      const raw = await readBody(req, limit);
      checkSigned(claim, raw);
      const request = parseSearchRequest(raw);
      const encryptedSummaries = req.headers[SUMMARIES_HEADER] === ENCRYPTED_SUMMARIES;
      const workspaceHeader = req.headers[WORKSPACE_HEADER];
      const workspaceId = typeof workspaceHeader === 'string' && WORKSPACE_ID_PATTERN.test(workspaceHeader) ? workspaceHeader : undefined;
      const scopeHeader = req.headers[SCOPE_HEADER];
      const scope = typeof scopeHeader === 'string' && scopeHeader !== '' ? scopeHeader : undefined;
      const answer = await options.search(request, { encryptedSummaries, ...(workspaceId ? { workspaceId } : {}), ...(scope ? { scope } : {}) });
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

  async function handleIndex(req: IncomingMessage, res: ServerResponse, index: IndexFn, files: boolean, claim: SignatureClaim | null): Promise<void> {
    try {
      const raw = await readBody(req, indexLimit);
      checkSigned(claim, raw);
      const items = parseIndexRequest(raw);
      const results = await index(items);
      const written = results.filter(result => result.ok).length;
      if (files) {
        indexedFiles += written;
      } else {
        indexed += written;
      }
      sendJson(res, 200, { results });
    } catch (error) {
      if (error instanceof SearchError) {
        sendJson(res, error.status, { error: error.message });
        return;
      }
      const errorName = error instanceof Error ? error.name : 'unknown';
      options.logError('[orchestrator] index failed', errorName);
      sendJson(res, 502, { error: 'index failed' });
    }
  }

  async function handleGet(req: IncomingMessage, res: ServerResponse, get: GetFn, claim: SignatureClaim | null): Promise<void> {
    try {
      const raw = await readBody(req, limit);
      checkSigned(claim, raw);
      const { schema, docId } = parseGetRequest(raw);
      const document = await get(schema, docId);
      sendJson(res, 200, { document: document ?? null });
    } catch (error) {
      if (error instanceof SearchError) {
        sendJson(res, error.status, { error: error.message });
        return;
      }
      const errorName = error instanceof Error ? error.name : 'unknown';
      options.logError('[orchestrator] get failed', errorName);
      sendJson(res, 502, { error: 'get failed' });
    }
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method === 'GET' && req.url === '/healthz') {
      sendJson(res, 200, { ok: true, served, indexed, indexedFiles });
      return;
    }
    const isSearch = req.method === 'POST' && req.url === '/search';
    const isIndexPath = req.url === INDEX_PATH || req.url === FILE_INDEX_PATH;
    const isIndex = req.method === 'POST' && isIndexPath && options.index !== undefined;
    const isGet = req.method === 'POST' && req.url === '/get' && options.get !== undefined;
    if (!isSearch && !isIndex && !isGet) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    let route: OrchestratorRoute = 'search';
    if (isIndex) {
      route = 'index';
    } else if (isGet) {
      route = 'get';
    }
    // A signed request's signature is checked here, before its body is read, and the body against it once read; one
    // with the token needs no more.
    let claim: SignatureClaim | null = null;
    if (!isAuthorized(req, options.token)) {
      const header = req.headers[SIGNATURE_HEADER];
      claim = verifier?.claim(typeof header === 'string' ? header : undefined, route, req.method ?? '', req.url ?? '') ?? null;
      if (!claim) {
        sendJson(res, 401, { error: 'unauthorized' });
        return;
      }
    }
    if (isIndex) {
      await handleIndex(req, res, options.index!, req.url === FILE_INDEX_PATH, claim);
      return;
    }
    if (isGet) {
      await handleGet(req, res, options.get!, claim);
      return;
    }
    await handleSearch(req, res, claim);
  }

  const server = createServer(handleRequest);
  server.listen(options.port, '0.0.0.0');
  return server;
}
