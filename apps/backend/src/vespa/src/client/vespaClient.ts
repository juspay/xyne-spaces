import { type ILogger } from '@xyne/vespa-ts';
import { Agent } from 'undici';
import pLimit from 'p-limit';
import { consoleLogger, getErrorMessage } from '../utils';
import { cleanDocumentFields } from '../../../utils/vespaTextValidation';
import type { InsertDocument, VespaSchema } from '../types';
import { config as appConfig } from '@/config/env';
import { gatewayTwinsToDek, sealForVespaGateway } from '@/services/encryption/transformForRecipient';
import { orchestratorSigner } from '@/services/indexing/orchestratorSigner';
import { SIGNATURE_HEADER } from '@xyne/orchestrator';
import { isCanvasChunk } from '@xyne/crypto/canvasBlob';
import { currentWorkspaceId } from '@/database/tenant/context';
import { scopeHeadersForAsync, scopeTokenForAsync } from '@/services/scopeHeaders';
import { SCOPE_TOKEN_HEADER } from '@/services/encryption/scopeToken';
import type { Parent } from '@/services/scopeParent';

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
  /**
   * The record the document is for, when the caller knows it: a write outside a job sends a token signed for it
   * rather than the request's user token. In a job the job's own record is used.
   */
  parent?: Parent;
};

const documentPathSegment = (name: string, value: string | undefined): string => {
  if (!value || value === '.' || value === '..' || /[/?#\\\s]/.test(value)) {
    throw new Error(`Invalid Vespa document ${name}`);
  }
  return encodeURIComponent(value);
};

const documentPath = (namespace: string | undefined, schema: string | undefined, docId: string | undefined): string =>
  `/document/v1/${documentPathSegment('namespace', namespace)}/${documentPathSegment('schema', schema)}/docid/${documentPathSegment('docId', docId)}`;

/** A document operation the gateway built for Vespa: its type and id there, and the fields to send. */
type GatewayDocument = { doctype: string; docid: string; fields?: Record<string, unknown>; encSummaries?: boolean };
type GatewayOperation = 'put' | 'update' | 'get' | 'remove';

const GATEWAY_DOCUMENT_PATH = '/v1/xyne/document';
const GATEWAY_SEARCH_REQUEST_PATH = '/v1/xyne/search-request';
const ORCHESTRATOR_SEARCH_PATH = '/search';
/** Suffix of a field's encrypted twin in Vespa. */
const TWIN_SUFFIX = '_enc';
/** How much of an orchestrator search error body is kept in the error message. */
const SEARCH_ERROR_BODY_CHARS = 200;
/** The request header (and its value) that asks for a search's hits from the `_enc` twins. */
const SUMMARIES_HEADER = 'X-Vespa-Summaries';
const ENCRYPTED_SUMMARIES = 'encrypted';
/** A keyed canvas's text fields, and the twins whose elements may only be sealed under its canvas key. */
const CANVAS_TEXT_FIELDS = ['chunks', 'chunks_summary'];
const CANVAS_CHUNK_TWINS = ['chunks_enc', 'chunks_summary_enc', 'claw_chunks_enc'];

/**
 * The workspace a document names in its own `workspaceId` field (a put's value, or an update's `{ assign }`), as the
 * gateway reads it when the caller names none: the memory and docling writers pass it only inside the document.
 */
function workspaceInFields(fields: Record<string, unknown> | undefined): string | undefined {
  let value = fields?.workspaceId;
  if (value && typeof value === 'object' && 'assign' in value) {
    value = (value as { assign: unknown }).assign;
  }
  if (typeof value === 'string' && value) {
    return value;
  }
  return undefined;
}

/**
 * Whether a hit may be a canvas whose content is under its canvas key, as the gateway's EncSummaries.keyedCanvas: it
 * fails closed, so a hit with no subApp is a canvas unless it is from another schema, and only `keyed: false` keeps text.
 */
function isKeyedCanvasHit(fields: Record<string, unknown>, schema?: string): boolean {
  const docType = typeof fields.sddocname === 'string' ? fields.sddocname : schema;
  let mayBeCanvas: boolean;
  if (fields.subApp !== undefined) {
    mayBeCanvas = fields.subApp === 'CANVAS';
  } else {
    mayBeCanvas = docType === undefined || /^file($|_)/.test(docType);
  }
  return mayBeCanvas && fields.keyed !== false;
}

/** A keyed canvas hit keeps its chunk text only sealed under the canvas key (the gateway's FR-7 rule). */
function keepOnlyCanvasSealedChunks(fields: Record<string, unknown>): void {
  for (const name of CANVAS_TEXT_FIELDS) {
    delete fields[name];
  }
  for (const name of CANVAS_CHUNK_TWINS) {
    const value = fields[name];
    if (Array.isArray(value)) {
      fields[name] = value.filter(isCanvasChunk);
    } else {
      delete fields[name];
    }
  }
}

/**
 * `_enc` twins in Vespa's answer, as the gateway handled them when it fronted Vespa (EncSummaries): with encSummaries
 * each twin replaces its field (ciphertext, opened by whoever reads it), else the twins are dropped.
 */
function applyEncSummaries(fieldsets: Record<string, unknown>[], encSummaries: boolean, schema?: string): void {
  for (const fields of fieldsets) {
    if (isKeyedCanvasHit(fields, schema)) {
      keepOnlyCanvasSealedChunks(fields);
    }
    const twinNames = Object.keys(fields).filter(name => name.endsWith(TWIN_SUFFIX));
    for (const twinName of twinNames) {
      if (encSummaries) {
        const fieldName = twinName.slice(0, -TWIN_SUFFIX.length);
        fields[fieldName] = fields[twinName];
      }
      delete fields[twinName];
    }
  }
}

/** Every hit's fields in a search answer, grouping lists included. */
function hitFields(node: unknown, out: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (!node || typeof node !== 'object') {
    return out;
  }
  const { fields, children } = node as { fields?: unknown; children?: unknown };
  if (fields && typeof fields === 'object') {
    out.push(fields as Record<string, unknown>);
  }
  if (Array.isArray(children)) {
    for (const child of children) {
      hitFields(child, out);
    }
  }
  return out;
}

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
  // The gateway as a transform only (VESPA_GATEWAY_URL): it builds each request, this client sends it to Vespa.
  private gatewayUrl: string;
  private gatewayToken: string;
  // Searches go to the orchestrator (ORCHESTRATOR_URL) instead of to Vespa.
  private searchServiceUrl: string;
  private searchServiceToken: string;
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
      gatewayUrl?: string;
      gatewayToken?: string;
      searchServiceUrl?: string;
      searchServiceToken?: string;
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
    this.gatewayUrl = (config?.gatewayUrl ?? appConfig.vespa.gatewayUrl ?? '').replace(/\/+$/, '');
    this.gatewayToken = config?.gatewayToken ?? appConfig.vespa.gatewayToken ?? '';
    this.searchServiceUrl = (config?.searchServiceUrl ?? appConfig.vespa.orchestratorUrl ?? '').replace(/\/+$/, '');
    this.searchServiceToken = config?.searchServiceToken ?? appConfig.vespa.orchestratorToken ?? '';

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

  /**
   * POST to the transform-only gateway (VESPA_GATEWAY_URL). Its refusals name the operation and the field, never a value,
   * so they are passed on.
   */
  private async gateway<T>(path: string, body: unknown, workspaceId?: string, extraHeaders: Record<string, string> = {}): Promise<T> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', ...extraHeaders };
    if (workspaceId) {
      headers['X-Workspace-Id'] = workspaceId;
    }
    const url = `${this.gatewayUrl}${path}`;
    const response = await this.fetchWithRetry(url, { method: 'POST', headers, body: JSON.stringify(body) }, 0, this.feedTimeoutMs);
    if (!response.ok) {
      const reason = await response.text();
      throw new Error(`Vespa gateway ${path} refused: ${response.status} ${reason}`);
    }
    return (await response.json()) as T;
  }

  /** The document operation as the gateway builds it for Vespa (hashed id and fields, twins), and its URL there. */
  private async gatewayDocument(
    operation: GatewayOperation,
    options: VespaConfigValues & { docId: string; workspaceId?: string },
    fields?: Record<string, unknown>,
  ): Promise<GatewayDocument & { url: string }> {
    const body: { operation: GatewayOperation; schema?: string; docid: string; fields?: Record<string, unknown> } = {
      operation,
      schema: options.schema,
      docid: options.docId,
    };
    if (fields) {
      body.fields = fields;
    }
    // One workspace for both steps: the gateway seals the twins under it, and they are converted under it.
    const workspaceId = options.workspaceId ?? workspaceInFields(fields);
    // The gateway forwards the workspace scope to the service that seals the twins. A write never sends the request's
    // user token: the job's token, or one signed for the document's record (the caller's, else the job's).
    const write = operation !== 'get';
    const scope = await scopeHeadersForAsync({ workspaceId, parent: options.parent, noUserToken: write });
    const built = await this.gateway<GatewayDocument>(GATEWAY_DOCUMENT_PATH, body, workspaceId, scope);
    // The gateway seals the `_enc` twins to the encryption service; they are stored under the workspace's key.
    if (built.fields) {
      built.fields = await gatewayTwinsToDek(built.fields, workspaceId);
    }
    const url = `${this.feedEndpoint}${documentPath(options.namespace, built.doctype, built.docid)}`;
    return { ...built, url };
  }

  /** The operation built by the gateway when this client goes through one (VESPA_GATEWAY_URL); undefined otherwise. */
  private async builtByGateway(
    operation: GatewayOperation,
    options: VespaConfigValues & { docId: string; workspaceId?: string },
    fields?: Record<string, unknown>,
  ): Promise<(GatewayDocument & { url: string }) | undefined> {
    if (!this.gatewayUrl) {
      return undefined;
    }
    return this.gatewayDocument(operation, options, fields);
  }

  private isGatewayUrl(url: string): boolean {
    return this.gatewayUrl !== '' && url.startsWith(this.gatewayUrl);
  }

  private isSearchServiceUrl(url: string): boolean {
    return this.searchServiceUrl !== '' && url.startsWith(this.searchServiceUrl);
  }

  /** Searches (to Vespa or the orchestrator) use the query connection pool; everything else the feed pool. */
  private isQueryUrl(url: string): boolean {
    if (this.isSearchServiceUrl(url)) {
      return true;
    }
    if (this.isGatewayUrl(url)) {
      return false;
    }
    return url.startsWith(this.queryEndpoint);
  }

  private tokenFor(url: string): string {
    if (this.isGatewayUrl(url)) {
      return this.gatewayToken;
    }
    if (this.isSearchServiceUrl(url)) {
      return this.searchServiceToken;
    }
    if (this.isQueryUrl(url)) {
      return this.queryToken;
    }
    return this.feedToken;
  }

  private async fetchWithRetry(
    url: string,
    options: RequestInit,
    retryCount = 0,
    timeoutMs?: number,
  ): Promise<Response> {
    // 401/403: a missing or wrong gateway token does not get better on retry
    const nonRetryableStatusCodes = [401, 403, 404];
    const dispatcher = this.isQueryUrl(url) ? this.queryDispatcher : this.feedDispatcher;
    const token = this.tokenFor(url);
    if (token) {
      options = { ...options, headers: { ...(options.headers as Record<string, string>), Authorization: `Bearer ${token}` } };
    }
    // A request to the orchestrator is signed as this process, anew on each attempt.
    const signer = this.isSearchServiceUrl(url) ? orchestratorSigner() : null;
    if (signer && typeof options.body === 'string') {
      const signature = signer.sign(options.method ?? 'GET', new URL(url).pathname, options.body);
      options = { ...options, headers: { ...(options.headers as Record<string, string>), [SIGNATURE_HEADER]: signature } };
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
   * `encryptedSummaries`: the encryption gateway answers this search from the encrypted twins
   * (`X-Vespa-Summaries: encrypted`): text fields come back as workspace-key ciphertext, not hashes.
   * Only for answers read as they are, with no Postgres refill: the Claw routes, which re-encrypt
   * them for Claw. Every other search keeps hashed values. scripts/validate-unreadable-boundaries.sh
   * pins where it may be set.
   *
   * With ORCHESTRATOR_URL the search goes to the orchestrator, which runs it (searchDirect).
   *
   * `workspaceId`: the workspace the search is for, sent to the gateway as `X-Workspace-Id`. Defaults to the open
   * request/job context's workspace; with neither, the header is left out.
   */
  async search<T>(
    payload: object,
    { encryptedSummaries = false, workspaceId }: { encryptedSummaries?: boolean; workspaceId?: string } = {},
  ): Promise<T> {
    const workspace = workspaceId ?? currentWorkspaceId() ?? undefined;
    if (!this.searchServiceUrl) {
      return this.searchDirect<T>(payload, { encryptedSummaries, workspaceId: workspace });
    }
    return this.searchThroughOrchestrator<T>(payload, encryptedSummaries, workspace);
  }

  private async searchThroughOrchestrator<T>(payload: object, encryptedSummaries: boolean, workspaceId?: string): Promise<T> {
    const url = `${this.searchServiceUrl}${ORCHESTRATOR_SEARCH_PATH}`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'Accept-Encoding': 'identity' };
    if (encryptedSummaries) {
      headers[SUMMARIES_HEADER] = ENCRYPTED_SUMMARIES;
    }
    if (workspaceId) {
      headers['X-Workspace-Id'] = workspaceId;
    }
    // The orchestrator runs the search with this token: the calls it makes for it (sealing the query for the
    // gateway) carry it. A search names no one record: the request's user token, or the running job's.
    const scope = await scopeTokenForAsync({ workspaceId });
    if (scope) {
      headers[SCOPE_TOKEN_HEADER] = scope;
    }
    try {
      const response = await this.fetchWithRetry(url, { method: 'POST', headers, body: JSON.stringify(payload) });
      if (!response.ok) {
        // the search pods answer errors with a status and a fixed message, never the query
        const reason = (await response.text()).slice(0, SEARCH_ERROR_BODY_CHARS);
        throw new Error(`Failed to search: ${response.status} ${reason}`);
      }
      return (await response.json()) as T;
    } catch (error: any) {
      this.logger.error(`VespaClient.search (orchestrator) error: ${error.message}`);
      throw new Error(`Vespa search error: ${error.message}`);
    }
  }

  /**
   * The search run on Vespa from this process (through the transform-only gateway when configured). Words the caller
   * passed on encrypted (the brain's searches) are re-encrypted to the gateway, which alone opens them.
   */
  async searchDirect<T>(
    searched: object,
    { encryptedSummaries = false, workspaceId }: { encryptedSummaries?: boolean; workspaceId?: string } = {},
  ): Promise<T> {
    const url = `${this.queryEndpoint}/search/`;

    try {
      const payload = await sealForVespaGateway(searched, { workspaceId });
      // Through the transform-only gateway: it rewrites the request, this client runs it on Vespa.
      let rewritten: { request: object; encSummaries: boolean } | undefined;
      if (this.gatewayUrl) {
        const summaries: Record<string, string> = {};
        if (encryptedSummaries) {
          summaries[SUMMARIES_HEADER] = ENCRYPTED_SUMMARIES;
        }
        rewritten = await this.gateway<{ request: object; encSummaries: boolean }>(GATEWAY_SEARCH_REQUEST_PATH, payload, workspaceId, summaries);
      }
      const request = rewritten?.request ?? payload;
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
        body: JSON.stringify(request),
      });

      if (!response.ok) {
        // The body can quote the query: it is read, to free the connection, but not logged.
        await response.text();
        this.logger.error(`Vespa search failed - Status: ${response.status}, StatusText: ${response.statusText}`);
        throw new Error(`Failed to search: ${response.status} ${response.statusText}`);
      }

      const result = await response.json();
      if (rewritten) {
        const hits = hitFields((result as { root?: unknown }).root);
        applyEncSummaries(hits, rewritten.encSummaries);
      }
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

      const fields = cleanedDocument as unknown as Record<string, unknown>;
      const built = await this.builtByGateway('put', { ...options, docId: document.docId }, fields);
      const url = built?.url ?? `${this.feedEndpoint}${documentPath(options.namespace, options.schema, document.docId)}`;

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      // the encryption gateway in front of Vespa encrypts under this workspace instead of reading Vespa to find it
      if (!built && options.workspaceId) {
        headers['X-Workspace-Id'] = options.workspaceId;
      }
      const body = JSON.stringify({ fields: built?.fields ?? cleanedDocument });
      const response = await this.fetchWithRetry(url, { method: 'POST', headers, body }, 0, this.feedTimeoutMs);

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
    try {
      const built = await this.builtByGateway('get', options);
      const url = built?.url ?? `${this.feedEndpoint}${documentPath(namespace, schema, docId)}`;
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

      const document = (await response.json()) as { fields?: Record<string, unknown> };
      if (built && document?.fields) {
        applyEncSummaries([document.fields], built.encSummaries ?? false, options.schema);
      }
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
    const query = create ? '?create=true' : '';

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

      const built = await this.builtByGateway('update', options, updateObject);
      const documentUrl = built?.url ?? `${this.feedEndpoint}${documentPath(namespace, schema, docId)}`;
      const url = `${documentUrl}${query}`;

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      // the encryption gateway in front of Vespa encrypts under this workspace instead of reading Vespa to find it
      if (!built && workspaceId) {
        headers['X-Workspace-Id'] = workspaceId;
      }
      const body = JSON.stringify({ fields: built?.fields ?? updateObject });
      // An upsert stands in for a put (CRUDService.insert), so it gets the feed timeout too.
      const timeoutMs = create ? this.feedTimeoutMs : undefined;
      const response = await this.fetchWithRetry(url, { method: 'PUT', headers, body }, 0, timeoutMs);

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

  /**
   * A whole-document put under an explicit document id, for schemas whose document id isn't a field
   * (the brain's `<ownerId>~<id>`). Like insert: through the transform-only gateway when this client
   * has one (VESPA_GATEWAY_URL: hashed id and fields, twins stored under the workspace's key), else
   * to the feed endpoint (an encryption gateway in front of Vespa, or Vespa). Sealed values must be
   * re-wrapped for the gateway first (sealForVespaGateway).
   */
  async putDocument(
    schema: string,
    id: string,
    fields: Record<string, unknown>,
    options: { namespace: string; workspaceId?: string; parent?: Parent },
  ): Promise<void> {
    const target = { namespace: options.namespace, schema: schema as VespaSchema, docId: id, workspaceId: options.workspaceId, parent: options.parent };
    const built = await this.builtByGateway('put', target, fields);
    const url = built?.url ?? `${this.feedEndpoint}${documentPath(options.namespace, schema, id)}`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (!built && options.workspaceId) {
      headers['X-Workspace-Id'] = options.workspaceId;
    }
    const response = await this.fetchWithRetry(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ fields: built?.fields ?? fields }),
    }, 0, this.feedTimeoutMs);
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`Failed to put ${schema}/${id}: ${response.status} ${body.slice(0, 300)}`);
    }
  }

  /** Delete a document by its explicit id (through the gateway like deleteDocument); a missing document isn't an error. */
  async removeDocument(schema: string, id: string, options: { namespace: string; workspaceId?: string; parent?: Parent }): Promise<void> {
    const target = { namespace: options.namespace, schema: schema as VespaSchema, docId: id, workspaceId: options.workspaceId, parent: options.parent };
    const built = await this.builtByGateway('remove', target);
    const url = built?.url ?? `${this.feedEndpoint}${documentPath(options.namespace, schema, id)}`;
    const response = await this.fetchWithRetry(url, { method: 'DELETE' });
    if (!response.ok && response.status !== 404) {
      throw new Error(`Failed to delete ${schema}/${id}: ${response.status}`);
    }
  }

  async deleteDocument(options: VespaConfigValues & { docId: string }): Promise<void> {
    const { docId, namespace, schema } = options;

    try {
      const built = await this.builtByGateway('remove', options);
      const url = built?.url ?? `${this.feedEndpoint}${documentPath(namespace, schema, docId)}`;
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
