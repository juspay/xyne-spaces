import type { IndexItem, IndexItemResult } from './types.js';
import { SIGNATURE_HEADER, type RequestSigner } from './signature.js';

/**
 * Sends documents to the orchestrator with a sliding window: at most `window` documents are in flight, each in its own
 * request, so a slow document holds only its own slot and the next document goes out as soon as any one comes back.
 * Each push resolves when the orchestrator has written that document, and rejects when it did not, so the caller's
 * job fails and retries. A failure to reach the orchestrator (connection refused or reset, 502, 503, 504) is retried
 * here with backoff for `retryForMs`, so a short outage or a rolling restart does not fail jobs; a timeout is not
 * retried (the orchestrator may still be working on it), nor is a document's own failure.
 */
export interface OrchestratorClientOptions {
  /** The orchestrator's base URL (ORCHESTRATOR_URL). */
  url: string;
  /** Bearer token; needed when there is no `signer`. */
  token?: string;
  /** Signs each request as this caller (createRequestSigner). */
  signer?: RequestSigner;
  /** Most documents in flight at once (ORCHESTRATOR_PUSH_WINDOW, or ORCHESTRATOR_FILE_PUSH_WINDOW for files). */
  window: number;
  /** Where the batches go: '/index' (the default, normal flow) or '/index-files'. */
  path?: string;
  /** How long one document may take, in ms (default 5 minutes; set it above extraction + embedding for files). */
  timeoutMs?: number;
  /** How long to keep retrying when the orchestrator cannot be reached, in ms (default 2 minutes). */
  retryForMs?: number;
}

export interface OrchestratorClient {
  push(item: IndexItem): Promise<void>;
  /** One document by id, as the service's POST /get gives it; null when it does not exist. Not windowed. */
  get(schema: string, docId: string): Promise<unknown>;
}

const DEFAULT_INDEX_PATH = '/index';
const GET_PATH = '/get';
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_RETRY_FOR_MS = 2 * 60 * 1000;
/** First wait before retrying an unreachable orchestrator, doubled each time up to MAX_RETRY_DELAY_MS. */
const FIRST_RETRY_DELAY_MS = 1000;
const MAX_RETRY_DELAY_MS = 15 * 1000;
/** Answers that mean the orchestrator (or the way to it) is down, not that the document failed. */
const UNAVAILABLE_STATUSES = new Set([502, 503, 504]);

/** The orchestrator could not be reached, or said it is unavailable: worth retrying. */
class Unreachable extends Error {}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

type Pending = { item: IndexItem; resolve: () => void; reject: (error: Error) => void };

export function createOrchestratorClient(options: OrchestratorClientOptions): OrchestratorClient {
  if (!options.token && !options.signer) {
    throw new Error('the orchestrator client needs a signer or a token');
  }
  if (!Number.isInteger(options.window) || options.window < 1) {
    throw new Error('the push window must be a positive integer');
  }
  const baseUrl = options.url.replace(/\/+$/, '');
  const url = `${baseUrl}${options.path ?? DEFAULT_INDEX_PATH}`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retryForMs = options.retryForMs ?? DEFAULT_RETRY_FOR_MS;
  const waiting: Pending[] = [];
  let inFlight = 0;

  function push(item: IndexItem): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      waiting.push({ item, resolve, reject });
      fill();
    });
  }

  /** Sends waiting documents, one request each, while the window has room. */
  function fill(): void {
    while (inFlight < options.window && waiting.length > 0) {
      const pending = waiting.shift()!;
      inFlight++;
      void send(pending).finally(() => {
        inFlight--;
        fill();
      });
    }
  }

  async function send(pending: Pending): Promise<void> {
    let result: IndexItemResult | undefined;
    try {
      [result] = await withRetry(() => postIndex([pending.item]));
    } catch (error) {
      pending.reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    if (result?.ok) {
      pending.resolve();
      return;
    }
    const { schema, docId } = pending.item;
    pending.reject(new Error(`orchestrator did not write ${schema}/${docId}: ${result?.error ?? 'no result'}`));
  }

  /** Runs `call`, retrying while the orchestrator is unreachable, for at most retryForMs. */
  async function withRetry<T>(call: () => Promise<T>): Promise<T> {
    const giveUpAt = Date.now() + retryForMs;
    let delay = FIRST_RETRY_DELAY_MS;
    for (;;) {
      try {
        return await call();
      } catch (error) {
        if (!(error instanceof Unreachable) || Date.now() + delay > giveUpAt) {
          throw error;
        }
        await sleep(delay);
        delay = Math.min(delay * 2, MAX_RETRY_DELAY_MS);
      }
    }
  }

  /** A POST to the orchestrator; Unreachable when it cannot be reached or answers 502/503/504. */
  async function request(target: string, body: unknown): Promise<Response> {
    let response: Response;
    const text = JSON.stringify(body);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (options.token) {
      headers.Authorization = `Bearer ${options.token}`;
    }
    if (options.signer) {
      // signed per attempt: a retry is a new request
      headers[SIGNATURE_HEADER] = options.signer.sign('POST', new URL(target).pathname, text);
    }
    try {
      response = await fetch(target, {
        method: 'POST',
        headers,
        body: text,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (isTimeout(error)) {
        throw new Error(`orchestrator did not answer within ${timeoutMs} ms`);
      }
      const reason = error instanceof Error ? error.message : String(error);
      throw new Unreachable(`orchestrator unreachable: ${reason}`);
    }
    if (!response.ok) {
      // the orchestrator answers errors with a status and a fixed message, never a document's content
      const reason = (await response.text()).slice(0, 200);
      const message = `orchestrator answered ${response.status}: ${reason}`;
      if (UNAVAILABLE_STATUSES.has(response.status)) {
        throw new Unreachable(message);
      }
      throw new Error(message);
    }
    return response;
  }

  async function postIndex(items: IndexItem[]): Promise<IndexItemResult[]> {
    const response = await request(url, { items });
    const body = (await response.json()) as { results?: unknown };
    const results = body.results;
    if (!Array.isArray(results) || results.length !== items.length) {
      throw new Error('orchestrator answered without one result per document');
    }
    return results as IndexItemResult[];
  }

  async function get(schema: string, docId: string): Promise<unknown> {
    const response = await withRetry(() => request(`${baseUrl}${GET_PATH}`, { schema, docId }));
    const body = (await response.json()) as { document?: unknown };
    return body.document ?? null;
  }

  return { push, get };
}
