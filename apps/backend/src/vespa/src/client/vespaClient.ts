import { type ILogger } from '@xyne/vespa-ts';
import { Agent } from 'undici';
import pLimit from 'p-limit';
import { consoleLogger, getErrorMessage } from '../utils';
import { cleanDocumentFields } from '../../../utils/vespaTextValidation';
import type { InsertDocument, VespaSchema } from '../types';
import { config as appConfig } from '@/config/env';
import { isCanvasChunk } from '@xyne/shared/crypto/canvasBlob';

/** Canvas chunks come sealed under the canvas key, which only claw-auth holds: drop them so a canvas hit shows no text. */
function dropCanvasChunks(v: unknown): void {
  if (!v || typeof v !== 'object') return;
  for (const [k, x] of Object.entries(v)) {
    if (Array.isArray(x) && x.some(isCanvasChunk)) (v as Record<string, unknown>)[k] = x.filter((c) => !isCanvasChunk(c));
    else dropCanvasChunks(x);
  }
}

type VespaConfigValues = {
  namespace?: string;
  schema?: VespaSchema;
  cluster?: string;
  userId?: string;
};

const documentPathSegment = (name: string, value: string | undefined): string => {
  if (!value || value === '.' || value === '..' || /[/?#\\\s]/.test(value)) {
    throw new Error(`Invalid Vespa document ${name}`);
  }
  return encodeURIComponent(value);
};

const documentPath = (namespace: string | undefined, schema: string | undefined, docId: string | undefined): string =>
  `/document/v1/${documentPathSegment('namespace', namespace)}/${documentPathSegment('schema', schema)}/docid/${documentPathSegment('docId', docId)}`;

export interface BatchResult {
  docId: string;
  success: boolean;
  error?: string;
}

class VespaClient {
  private maxRetries: number;
  private retryDelay: number;
  private feedTimeoutMs: number;
  private feedEndpoint: string;
  private queryEndpoint: string;
  // Bearer tokens for an encryption gateway in front of Vespa (empty: none sent). Never logged.
  private queryToken: string;
  private feedToken: string;
  private logger: ILogger;
  private feedDispatcher: Agent;
  private queryDispatcher: Agent;
  private concurrencyLimit: ReturnType<typeof pLimit>;

  constructor(
    logger?: ILogger,
    config?: {
      vespaMaxRetryAttempts?: number;
      vespaRetryDelay?: number;
      vespaBaseHost?: string;
      feedEndpoint?: string;
      queryEndpoint?: string;
      maxConnections?: number;
      maxConcurrentRequests?: number;
      feedTimeoutMs?: number;
      queryToken?: string;
      feedToken?: string;
    },
  ) {
    this.logger = logger || consoleLogger;
    this.maxRetries = config?.vespaMaxRetryAttempts || 3;
    this.retryDelay = config?.vespaRetryDelay || 1000;

    // 8083, not 8080: y-sweet owns 8080 and MESSAGE_CLASSIFIER_URL uses 8082 locally, so Vespa's feed port is
    // published on 8083 (see vespa-core/deployment/docker-compose.dev.yml).
    this.feedEndpoint = config?.feedEndpoint || `http://localhost:8083`;
    this.queryEndpoint = config?.queryEndpoint || `http://localhost:8081`;
    this.queryToken = config?.queryToken ?? appConfig.vespa.queryToken ?? '';
    this.feedToken = config?.feedToken ?? appConfig.vespa.feedToken ?? '';

    const maxConnections = config?.maxConnections || 16;
    const agentOptions = {
      keepAliveTimeout: 30_000,
      keepAliveMaxTimeout: 60_000,
      pipelining: 1,
      connections: maxConnections,
    };
    this.feedDispatcher = new Agent(agentOptions);
    this.queryDispatcher = new Agent(agentOptions);

    // Per-request timeout applied ONLY to document inserts (see `insert`), so a slow
    // Vespa feed — e.g. embedding at index time via the tei-batch-proxy — fails
    // predictably instead of hanging on undici's defaults. Other feed ops
    // (update/delete) and queries are unaffected. Tunable via VESPA_FEED_TIMEOUT_MS;
    // keep it >= the gateway timeout in front of Vespa so the gateway decides first.
    this.feedTimeoutMs =
      config?.feedTimeoutMs ?? appConfig.vespa.feedTimeoutMs;

    this.concurrencyLimit = pLimit(config?.maxConcurrentRequests || 10);

    this.logger.info(`[VESPA CLIENT] Initialized - feedEndpoint: ${this.feedEndpoint}, queryEndpoint: ${this.queryEndpoint}, maxConnections: ${maxConnections}, maxConcurrentRequests: ${config?.maxConcurrentRequests || 10}, feedTimeoutMs: ${this.feedTimeoutMs}`);
  }

  private async delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private async fetchWithRetry(
    url: string,
    options: RequestInit,
    retryCount = 0,
    timeoutMs?: number,
  ): Promise<Response> {
    // 401/403: a missing or wrong gateway token does not get better on retry
    const nonRetryableStatusCodes = [401, 403, 404];
    const isQuery = url.startsWith(this.queryEndpoint);
    const dispatcher = isQuery ? this.queryDispatcher : this.feedDispatcher;
    const token = isQuery ? this.queryToken : this.feedToken;
    if (token) {
      options = { ...options, headers: { ...(options.headers as Record<string, string>), Authorization: `Bearer ${token}` } };
    }
    // Opt-in per-attempt timeout (used by `insert`): a fresh abort signal each attempt
    // so retries get the full budget. Callers that pass no timeoutMs are untouched.
    if (timeoutMs) {
      options = { ...options, signal: AbortSignal.timeout(timeoutMs) };
    }
    this.logger.info('timeout for vespa insertion',{timeoutMs});
    try {
      const response = await fetch(url, { ...options, dispatcher } as any);
      if (!response.ok) {
        // Don't need to retry for non-retryable status codes
        if (nonRetryableStatusCodes.includes(response.status)) {
          throw new Error(`Non-retryable error: ${response.status} ${response.statusText}`);
        }

        // Retry for 429 (Too Many Requests) or 5xx errors
        if ((response.status === 429 || response.status >= 500) && retryCount < this.maxRetries) {
          this.logger.info('retrying due to status: ', response.status);
          await this.delay(this.retryDelay * Math.pow(2, retryCount));
          return this.fetchWithRetry(url, options, retryCount + 1, timeoutMs);
        }
      }

      return response;
    } catch (error) {
      const errorMessage = getErrorMessage(error);

      if (retryCount < this.maxRetries && !errorMessage.includes('Non-retryable error')) {
        await this.delay(this.retryDelay * Math.pow(2, retryCount)); // Exponential backoff
        return this.fetchWithRetry(url, options, retryCount + 1, timeoutMs);
      }
      throw error;
    }
  }

  /**
   * `privateQuery`: the query is unsent text, so an error body, which can echo it, is not logged.
   *
   * `encryptedSummaries`: the encryption gateway answers this search from the encrypted twins
   * (`X-Vespa-Summaries: encrypted`): text fields come back as workspace-key ciphertext, not hashes.
   * Only for answers read as they are, with no Postgres refill: the Claw routes, which re-encrypt
   * them for Claw. Every other search keeps hashed values. scripts/validate-unreadable-boundaries.sh
   * pins where it may be set.
   */
  async search<T>(
    payload: object,
    { privateQuery = false, encryptedSummaries = false }: { privateQuery?: boolean; encryptedSummaries?: boolean } = {},
  ): Promise<T> {
    const url = `${this.queryEndpoint}/search/`;

    try {
      const response = await this.fetchWithRetry(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(encryptedSummaries ? { 'X-Vespa-Summaries': 'encrypted' } : {}),
          // Disable response compression: undici's custom Agent dispatcher we
          // configure above doesn't auto-decompress gzip, and Vespa otherwise
          // gzips any response above its threshold (hit by within-doc searches
          // that include chunks_summary + full matchfeatures). Without this,
          // response.json() chokes on raw 1f 8b... gzip bytes.
          'Accept-Encoding': 'identity',
        },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const errorText = response.statusText;
        const errorBody = await response.text();
        this.logger.error(
          `Vespa search failed - Status: ${response.status}, StatusText: ${errorText}`,
        );
        this.logger.error(`Vespa error body: ${privateQuery ? '(private query, not logged)' : errorBody}`);
        throw new Error(`Failed to search: ${response.status} ${response.statusText}`);
      }

      const result = await response.json();
      dropCanvasChunks(result);
      return result as T;
    } catch (error: any) {
      this.logger.error(`VespaClient.search error: ${error.message}`, error);
      throw new Error(`Vespa search error: ${error.message}`);
    }
  }

  async insert(document: InsertDocument, options: VespaConfigValues & { workspaceId?: string }): Promise<void> {
    try {
      // Clean document fields to remove Unicode replacement characters before insertion
      const cleanedDocument = cleanDocumentFields(document);

      const url = `${this.feedEndpoint}${documentPath(options.namespace, options.schema, document.docId)}`;
      const response = await this.fetchWithRetry(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // the encryption gateway encrypts under this workspace instead of reading Vespa to find it
          ...(options.workspaceId ? { 'X-Workspace-Id': options.workspaceId } : {}),
        },
        body: JSON.stringify({ fields: cleanedDocument }),
      }, 0, this.feedTimeoutMs);

      if (!response.ok) {
        const errorText = response.statusText;
        const errorBody = await response.text();
        this.logger.error(`Vespa error: ${errorBody}`);
        throw new Error(`Failed to insert document: ${response.status} ${errorText}`);
      }

      this.logger.info(`Document ${document.docId} inserted successfully`);
    } catch (error) {
      const errMessage = getErrorMessage(error);
      this.logger.error(`Error inserting document ${document.docId}: ${errMessage}`, error);


      throw new Error(`Error inserting document ${document.docId}: ${errMessage}`);
    }
  }

  async getDocument(options: VespaConfigValues & { docId: string }): Promise<any> {
    const { docId, namespace, schema } = options;
    const url = `${this.feedEndpoint}${documentPath(namespace, schema, docId)}`;
    try {
      const response = await this.fetchWithRetry(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          // Same reason as VespaClient.search() — our custom undici Agent
          // dispatcher doesn't auto-decompress, and the document API gzips
          // KB docs (full chunks array is large). 'identity' tells Vespa
          // to skip compression so response.json() can parse it.
          'Accept-Encoding': 'identity',
        },
      });
      if (!response.ok) {
        const errorText = response.statusText;
        const errorBody = await response.text();
        throw new Error(`Failed to fetch document: ${response.status} ${errorText} - ${errorBody}`);
      }

      const document = await response.json();
      dropCanvasChunks(document);
      return document;
    } catch (error) {
      const errMessage = getErrorMessage(error);
      if (errMessage.startsWith('Non-retryable error: 404')) {
        return null;
      }
      throw new Error(`Error fetching document docId: ${docId} - ${errMessage}`);
    }
  }

  async updateDocument(
    updatedFields: Record<string, any>,
    options: VespaConfigValues & { docId: string; create?: boolean; workspaceId?: string },
  ): Promise<void> {
    const { docId, namespace, schema, create, workspaceId } = options;
    // create=true upserts: Vespa builds the doc from these assign ops when it
    // doesn't exist yet, instead of silently no-oping the partial update.
    const url = `${this.feedEndpoint}${documentPath(namespace, schema, docId)}${
      create ? '?create=true' : ''
    }`;

    try {
      // Clean updated fields to remove Unicode replacement characters
      const cleanedFields = cleanDocumentFields(updatedFields);

      const updateObject = Object.entries(cleanedFields).reduce(
        (prev, [key, value]) => {
          prev[key] = { assign: value };
          return prev;
        },
        {} as Record<string, any>,
      );

      // An upsert stands in for a put (CRUDService.insert), so it gets the feed timeout too.
      const response = await this.fetchWithRetry(url, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          // the encryption gateway encrypts under this workspace instead of reading Vespa to find it
          ...(workspaceId ? { 'X-Workspace-Id': workspaceId } : {}),
        },
        body: JSON.stringify({
          fields: updateObject,
        }),
      }, 0, create ? this.feedTimeoutMs : undefined);

      if (!response.ok) {
        const errorText = response.statusText;
        this.logger.error(`Vespa error: ${await response.text()}`);
        throw new Error(`Failed to update document: ${response.status} ${errorText}`);
      }

      this.logger.info(`Successfully updated document ${docId} in schema ${schema}`);
    } catch (error) {
      const errMessage = getErrorMessage(error);
      this.logger.error(
        `Error updating document ${docId} in schema ${schema}: ${errMessage}`,
        error,
      );
      throw new Error(`Error updating document ${docId}: ${errMessage}`);
    }
  }

  async deleteDocument(options: VespaConfigValues & { docId: string }): Promise<void> {
    const { docId, namespace, schema } = options;
    const url = `${this.feedEndpoint}${documentPath(namespace, schema, docId)}`;

    try {
      const response = await this.fetchWithRetry(url, {
        method: 'DELETE',
      });

      if (!response.ok) {
        const errorText = response.statusText;
        throw new Error(`Failed to delete document: ${response.status} ${errorText}`);
      }

      this.logger.info(`Document ${docId} deleted successfully.`);
    } catch (error) {
      const errMessage = getErrorMessage(error);
      this.logger.error(`Error deleting document ${docId}: ${errMessage}`, error);
      throw new Error(`Error deleting document ${docId}: ${errMessage}`);
    }
  }

  async feedBatch(
    documents: InsertDocument[],
    options: VespaConfigValues & { workspaceId?: string },
  ): Promise<BatchResult[]> {
    this.logger.info(`[BATCH FEED] Starting batch insert of ${documents.length} documents with concurrency limit`);
    const startTime = Date.now();

    const results = await Promise.allSettled(
      documents.map((doc) =>
        this.concurrencyLimit(() => this.insert(doc, options)),
      ),
    );

    const duration = Date.now() - startTime;
    const successCount = results.filter(r => r.status === 'fulfilled').length;
    this.logger.info(`[BATCH FEED] Completed ${successCount}/${documents.length} documents in ${duration}ms`);

    return results.map((result, index) => {
      const docId = documents[index].docId;
      if (result.status === 'fulfilled') {
        return { docId, success: true };
      }
      this.logger.error(`Batch feed failed for ${docId}: ${result.reason}`);
      return { docId, success: false, error: getErrorMessage(result.reason) };
    });
  }

  async updateBatch(
    updates: { docId: string; fields: Record<string, any>; workspaceId?: string }[],
    options: VespaConfigValues & { create?: boolean },
  ): Promise<BatchResult[]> {
    this.logger.info(`[BATCH UPDATE] Starting batch update of ${updates.length} documents with concurrency limit`);
    const startTime = Date.now();

    const results = await Promise.allSettled(
      updates.map((update) =>
        this.concurrencyLimit(() =>
          this.updateDocument(update.fields, { ...options, docId: update.docId, workspaceId: update.workspaceId }),
        ),
      ),
    );

    const duration = Date.now() - startTime;
    const successCount = results.filter(r => r.status === 'fulfilled').length;
    this.logger.info(`[BATCH UPDATE] Completed ${successCount}/${updates.length} documents in ${duration}ms`);

    return results.map((result, index) => {
      const docId = updates[index].docId;
      if (result.status === 'fulfilled') {
        return { docId, success: true };
      }
      this.logger.error(`Batch update failed for ${docId}: ${result.reason}`);
      return { docId, success: false, error: getErrorMessage(result.reason) };
    });
  }

  async close(): Promise<void> {
    await Promise.all([
      this.feedDispatcher.close(),
      this.queryDispatcher.close(),
    ]);
    this.logger.info('VespaClient connections closed');
  }
}

export default VespaClient;
