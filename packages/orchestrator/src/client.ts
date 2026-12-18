import type { IndexItem, IndexItemResult } from './types.js';

/**
 * Sends documents to the orchestrator with a sliding window: at most `window` documents are in flight. Documents
 * that are ready together go in one POST (/index, or /index-files for files), and as a batch comes back its room goes to the next ones, so the
 * service is never handed more than it can take and a slow batch does not stop the rest. Each push resolves when the
 * service has written that document, and rejects when it did not, so the caller's job fails and retries.
 */
export interface OrchestratorClientOptions {
  /** The orchestrator's base URL (ORCHESTRATOR_URL). */
  url: string;
  token: string;
  /** Most documents in flight at once (ORCHESTRATOR_PUSH_WINDOW, or ORCHESTRATOR_FILE_PUSH_WINDOW for files). */
  window: number;
  /** Where the batches go: '/index' (the default, normal flow) or '/index-files'. */
  path?: string;
  /** How long one batch may take, in ms (default 5 minutes: a batch can hold a large file's embeddings). */
  timeoutMs?: number;
}

export interface OrchestratorClient {
  push(item: IndexItem): Promise<void>;
  /** One document by id, as the service's POST /get gives it; null when it does not exist. Not windowed. */
  get(schema: string, docId: string): Promise<unknown>;
}

const DEFAULT_INDEX_PATH = '/index';
const GET_PATH = '/get';
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
/** Most documents one POST /index takes (the service's MAX_INDEX_ITEMS). */
const MAX_BATCH = 100;

type Pending = { item: IndexItem; resolve: () => void; reject: (error: Error) => void };

export function createOrchestratorClient(options: OrchestratorClientOptions): OrchestratorClient {
  if (!options.token) {
    throw new Error('the orchestrator client needs a token');
  }
  if (!Number.isInteger(options.window) || options.window < 1) {
    throw new Error('the push window must be a positive integer');
  }
  const baseUrl = options.url.replace(/\/+$/, '');
  const url = `${baseUrl}${options.path ?? DEFAULT_INDEX_PATH}`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const waiting: Pending[] = [];
  let inFlight = 0;
  let flushScheduled = false;

  function push(item: IndexItem): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      waiting.push({ item, resolve, reject });
      scheduleFlush();
    });
  }

  // On the next turn, so documents that become ready together go in one batch.
  function scheduleFlush(): void {
    if (flushScheduled) {
      return;
    }
    flushScheduled = true;
    setImmediate(flush);
  }

  function flush(): void {
    flushScheduled = false;
    const room = Math.min(options.window - inFlight, MAX_BATCH);
    if (room <= 0 || waiting.length === 0) {
      return;
    }
    const batch = waiting.splice(0, room);
    inFlight += batch.length;
    void send(batch).finally(() => {
      inFlight -= batch.length;
      scheduleFlush();
    });
  }

  async function send(batch: Pending[]): Promise<void> {
    let results: IndexItemResult[];
    try {
      results = await post(batch.map(pending => pending.item));
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      for (const pending of batch) {
        pending.reject(failure);
      }
      return;
    }
    batch.forEach((pending, index) => {
      const result = results[index];
      if (result?.ok) {
        pending.resolve();
        return;
      }
      const { schema, docId } = pending.item;
      pending.reject(new Error(`orchestrator did not write ${schema}/${docId}: ${result?.error ?? 'no result'}`));
    });
  }

  async function post(items: IndexItem[]): Promise<IndexItemResult[]> {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${options.token}` },
      body: JSON.stringify({ items }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      // the service answers errors with a status and a fixed message, never a document's content
      const reason = (await response.text()).slice(0, 200);
      throw new Error(`orchestrator answered ${response.status}: ${reason}`);
    }
    const body = (await response.json()) as { results?: unknown };
    const results = body.results;
    if (!Array.isArray(results) || results.length !== items.length) {
      throw new Error('orchestrator answered without one result per document');
    }
    return results as IndexItemResult[];
  }

  async function get(schema: string, docId: string): Promise<unknown> {
    const response = await fetch(`${baseUrl}${GET_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${options.token}` },
      body: JSON.stringify({ schema, docId }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      const reason = (await response.text()).slice(0, 200);
      throw new Error(`orchestrator answered ${response.status} for ${schema}/${docId}: ${reason}`);
    }
    const body = (await response.json()) as { document?: unknown };
    return body.document ?? null;
  }

  return { push, get };
}
