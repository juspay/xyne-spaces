import { Readable } from 'stream';
import type { ReadableStream as WebReadableStream } from 'stream/web';
import { type IngestParserName } from '@xyne/spec';
import { runIngestParser } from '@xyne/transform';
import type { UploadOptions, UploadResult } from '@xyne/storage';
import { config } from '@/config/env';
import { withFileCaller } from '@/middleware/clientFileEncryption';
import { getEncryptionProvider, type IngestRecord, type SealEventTarget } from '@/services/encryption';
import { getStorageService } from '@/services/storage';
import { logger } from '@/utils/logger';

/**
 * How migration importers (Jira, Confluence, Slack) read their sources and turn what they read
 * into the records they store. With the migration gateway on (MIGRATION_GATEWAY_ENABLED and the
 * encryption service), the backend never holds a source's text:
 * - `readSource` seals each request for the egress proxy, which calls the source and encrypts
 *   the answer's text fields for its lane (the encryption service's `reply_rules`); ids, cursors
 *   and timestamps stay readable for paging;
 * - `ingest` hands that answer to the encryption service, whose transformer parses it (shared
 *   INGEST_PARSERS) into facts the backend reads and values it stores as they come back;
 * - `storeSourceFile` has the proxy download a file as a container encrypted for its lane, and
 *   stores it re-encrypted under the workspace storage key.
 * Off, the same calls go straight to the source and run the same parsers here, as before.
 */

export type MigrationSource = 'jira' | 'confluence' | 'slack';

export type SourceRequest = {
  /** Path and query on the source's API (`/rest/api/3/search/jql`, `/conversations.history?channel=…`). */
  path: string;
  method?: 'GET' | 'POST';
  /** A POST's JSON body. */
  body?: unknown;
  /** Slack only: the bot or user token (`xoxb-…`, `xoxp-…`). */
  slackToken?: string;
};

/** A source's answer. Through the gateway its text fields are ciphertext only `ingest` opens. */
export type SourceAnswer = { status: number; headers: Record<string, string>; body: unknown };

export class SourceRequestError extends Error {
  constructor(
    readonly source: MigrationSource,
    readonly status: number,
    context: string,
    detail?: string,
  ) {
    super(`${source} request failed (${status}) during ${context}${detail ? `: ${detail}` : ''}`);
    this.name = 'SourceRequestError';
  }
}

export function migrationGatewayEnabled(): boolean {
  return config.migrationGateway.enabled;
}

/**
 * An import that still reads its source directly (Confluence pages, Notion, the Slack bot's
 * /sync-jiraffe, the old Slack worker), so the backend would hold the source's text. With the
 * gateway on it is refused instead: thrown before anything is read.
 */
export class DirectReadBlockedError extends Error {
  constructor(readonly what: string) {
    super(`${what} is not available while the migration gateway is on: it would read the source's text here, outside the encryption service.`);
    this.name = 'DirectReadBlockedError';
  }
}

/** Throws DirectReadBlockedError when the gateway is on: call it before an import that reads its source directly. */
export function refuseDirectRead(what: string): void {
  if (migrationGatewayEnabled()) throw new DirectReadBlockedError(what);
}

/** Above the 60 s the seal gives a source's answer; a direct read's own limit. */
const EGRESS_TIMEOUT_MS = 75_000;
/** Above the 5 minutes the seal gives a file; a direct download's own limit. */
const EGRESS_FILE_TIMEOUT_MS = 6 * 60_000;
const SLACK_API_BASE_URL = 'https://slack.com/api';

const RETRYABLE_STATUS_CODES = new Set([429, 500, 502, 503, 504]);
const MAX_ATTEMPTS = 5;
const BASE_RETRY_DELAY_MS = 1000;
const MAX_RETRY_DELAY_MS = 15000;
/** A source's own `Retry-After` is honoured up to this (Slack asks for up to a minute). */
const MAX_RETRY_AFTER_MS = 60_000;

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

function egress(): { url: string; proxyClient: { role: 'egress'; version: number } } {
  const { transitProxyEgressUrl, transitProxyEgressKeyVersion } = config.internal;
  if (!transitProxyEgressUrl) throw new Error('The migration gateway needs TRANSIT_PROXY_EGRESS_URL');
  return { url: transitProxyEgressUrl, proxyClient: { role: 'egress', version: transitProxyEgressKeyVersion } };
}

function slackToken(request: SourceRequest): string {
  if (!request.slackToken) throw new Error('A Slack request needs its token');
  return request.slackToken;
}

function sourceTarget(source: MigrationSource, request: SourceRequest): SealEventTarget {
  if (source === 'slack') return { type: 'slack', path: request.path, method: request.method, authorization: `Bearer ${slackToken(request)}` };
  return { type: source, path: request.path, method: request.method };
}

/** The rate-limit headers of an answer: all an importer needs to wait out a limit. */
function rateLimitHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (lower === 'retry-after' || lower.startsWith('x-ratelimit-') || lower.startsWith('x-rate-limit-')) out[lower] = value;
  });
  return out;
}

/** Where a source is when read directly, and with whose credentials. */
function directTarget(source: MigrationSource, request: SourceRequest): { baseUrl: string; authorization: string } {
  if (source === 'slack') return { baseUrl: SLACK_API_BASE_URL, authorization: `Bearer ${slackToken(request)}` };
  if (source === 'jira') {
    const { baseUrl, migrationBotEmail, migrationBotAuthToken } = config.jira;
    if (!baseUrl || !migrationBotEmail || !migrationBotAuthToken) {
      throw new Error('Jira migration requires JUSPAY_JIRA_BASEURL, JIRA_MIGRATION_BOT_EMAIL, and JIRA_MIGRATION_BOT_AUTH_TOKEN');
    }
    return { baseUrl: baseUrl.replace(/\/$/, ''), authorization: `Basic ${Buffer.from(`${migrationBotEmail}:${migrationBotAuthToken}`).toString('base64')}` };
  }
  const { baseUrl, email, apiToken, authToken } = config.confluence;
  if (!baseUrl) throw new Error('CONFLUENCE_BASE_URL is required');
  const authorization = authToken
    ? `Bearer ${authToken}`
    : email && apiToken
      ? `Basic ${Buffer.from(`${email}:${apiToken}`).toString('base64')}`
      : '';
  if (!authorization) throw new Error('Confluence requires CONFLUENCE_AUTH_TOKEN or CONFLUENCE_EMAIL and CONFLUENCE_API_TOKEN');
  return { baseUrl: baseUrl.replace(/\/$/, ''), authorization };
}

async function readThroughGateway(source: MigrationSource, request: SourceRequest): Promise<SourceAnswer> {
  const { url, proxyClient } = egress();
  const { sealed } = await getEncryptionProvider().sealEvent({
    proxyClient,
    ...(request.method === 'POST' ? { body: JSON.stringify(request.body ?? {}) } : {}),
    target: sourceTarget(source, request),
  });
  const response = await fetch(`${url}/deliver`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sealed }),
    redirect: 'manual',
    signal: AbortSignal.timeout(EGRESS_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Egress proxy answered ${response.status} for a ${source} request`);
  const answer = (await response.json()) as { status: number; headers?: Record<string, string>; body: unknown };
  return { status: answer.status, headers: answer.headers ?? {}, body: answer.body };
}

async function readDirectly(source: MigrationSource, request: SourceRequest): Promise<SourceAnswer> {
  const { baseUrl, authorization } = directTarget(source, request);
  const post = request.method === 'POST';
  const response = await fetch(`${baseUrl}${request.path}`, {
    method: post ? 'POST' : 'GET',
    headers: { Accept: 'application/json', Authorization: authorization, ...(post ? { 'Content-Type': 'application/json' } : {}) },
    ...(post ? { body: JSON.stringify(request.body ?? {}) } : {}),
    signal: AbortSignal.timeout(EGRESS_TIMEOUT_MS),
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON: kept as text
  }
  return { status: response.status, headers: rateLimitHeaders(response.headers), body };
}

/** One request to `source`, through the egress proxy when the gateway is on. Any status comes back. */
export function readSource(source: MigrationSource, request: SourceRequest): Promise<SourceAnswer> {
  return migrationGatewayEnabled() ? readThroughGateway(source, request) : readDirectly(source, request);
}

function retryDelayMs(attempt: number, retryAfter: string | undefined): number {
  if (retryAfter) {
    const seconds = Number(retryAfter);
    const ms = !Number.isNaN(seconds) && seconds >= 0 ? seconds * 1000 : Date.parse(retryAfter) - Date.now();
    if (!Number.isNaN(ms)) return Math.min(Math.max(0, ms), MAX_RETRY_AFTER_MS);
  }
  const exponential = Math.min(BASE_RETRY_DELAY_MS * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS);
  return Math.min(exponential + Math.floor(Math.random() * 250), MAX_RETRY_DELAY_MS);
}

/**
 * `readSource` until a 2xx: a 429 or 5xx (after its `Retry-After`) and a network error are tried
 * again, up to 5 times. Throws `SourceRequestError` otherwise; through the gateway the error
 * carries only the status, since the answer's text is encrypted.
 */
export async function readSourceOk(source: MigrationSource, request: SourceRequest, context: string, logPrefix: string): Promise<SourceAnswer> {
  for (let attempt = 1; ; attempt += 1) {
    let answer: SourceAnswer;
    try {
      answer = await readSource(source, request);
    } catch (error) {
      if (attempt >= MAX_ATTEMPTS) throw error;
      const delayMs = retryDelayMs(attempt, undefined);
      logger.warn(`${logPrefix} Retrying ${source} request after network error`, {
        context,
        attempt,
        maxAttempts: MAX_ATTEMPTS,
        delayMs,
        error: error instanceof Error ? error.message : String(error),
      });
      await sleep(delayMs);
      continue;
    }
    if (answer.status >= 200 && answer.status < 300) return answer;
    if (!RETRYABLE_STATUS_CODES.has(answer.status) || attempt >= MAX_ATTEMPTS) {
      const detail = !migrationGatewayEnabled() && typeof answer.body === 'string' ? answer.body : !migrationGatewayEnabled() ? JSON.stringify(answer.body) : undefined;
      throw new SourceRequestError(source, answer.status, context, detail);
    }
    const delayMs = retryDelayMs(attempt, answer.headers['retry-after']);
    logger.warn(`${logPrefix} Retrying ${source} request after retryable response`, {
      context,
      attempt,
      maxAttempts: MAX_ATTEMPTS,
      statusCode: answer.status,
      delayMs,
    });
    await sleep(delayMs);
  }
}

export type IngestCall = { parser: IngestParserName; input: unknown; context?: Record<string, unknown> };

/** JSON bytes per encryption-service call: well under its 10 MB body limit. */
export const INGEST_CALL_MAX_BYTES = 8 * 1024 * 1024;

const jsonBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));

/**
 * `items` in runs whose JSON stays within `maxBytes` each (one item alone may not), so a page an
 * importer read can be ingested in pieces: each record of a page (an issue, a message) is its
 * own ciphertext, so splitting the list splits nothing that is encrypted.
 */
export function splitBySize<T>(items: readonly T[], maxBytes: number = INGEST_CALL_MAX_BYTES - 64 * 1024): T[][] {
  const runs: T[][] = [];
  let run: T[] = [];
  let size = 2;
  for (const item of items) {
    const bytes = jsonBytes(item) + 1;
    if (bytes + 2 > maxBytes) throw new Error(`One record is ${bytes} bytes, more than an ingest call may carry (${maxBytes})`);
    if (run.length > 0 && size + bytes > maxBytes) {
      runs.push(run);
      run = [];
      size = 2;
    }
    run.push(item);
    size += bytes;
  }
  if (run.length > 0) runs.push(run);
  return runs;
}

/**
 * The records each call's parser makes of its input, one list per call, in order: through the
 * encryption service with the gateway on (values come back as their columns store them), here
 * otherwise (values plain, encrypted on write as before). Calls are sent in runs that stay
 * under the service's body limit.
 */
export async function ingest(workspaceId: string, calls: readonly IngestCall[]): Promise<IngestRecord[][]> {
  if (calls.length === 0) return [];
  if (!migrationGatewayEnabled()) {
    return calls.map(call => runIngestParser(call.parser, call.input, call.context ?? {}).items.map(({ facts, values }) => ({ facts, values })));
  }
  const { proxyClient } = egress();
  const results: IngestRecord[][] = [];
  for (const run of splitBySize(calls, INGEST_CALL_MAX_BYTES)) {
    const out = await getEncryptionProvider().ingest({
      proxyClient,
      workspaceId,
      requests: run.map(call => ({ parser: call.parser, input: call.input, ...(call.context ? { context: call.context } : {}) })),
    });
    results.push(...out.map(result => result.items));
  }
  return results;
}

export type SourceFile = {
  source: MigrationSource;
  /** The file's URL on its source (an attachment's `content`, a Slack file's `url_private`). */
  url: string;
  slackToken?: string;
};

/**
 * Downloads `file` and stores it (`upload`: its storage name and scope; never the file's real
 * name, which the backend does not hold through the gateway). Through the gateway the proxy
 * downloads it as a container encrypted for its lane, stored re-encrypted under the workspace
 * storage key without the backend ever holding the file. Throws `SourceRequestError` when the
 * source does not answer 2xx.
 */
export async function storeSourceFile(file: SourceFile, upload: UploadOptions, context: string): Promise<UploadResult & { contentType: string }> {
  if (!migrationGatewayEnabled()) {
    const { authorization } = directTarget(file.source, { path: '', slackToken: file.slackToken });
    const response = await fetch(file.url, { headers: { Authorization: authorization }, signal: AbortSignal.timeout(EGRESS_FILE_TIMEOUT_MS) });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new SourceRequestError(file.source, response.status, context);
    }
    const contentType = upload.contentType || response.headers.get('content-type') || 'application/octet-stream';
    // Streamed: a file (up to a gigabyte on Slack) never lands whole in memory.
    const body = Readable.fromWeb(response.body as unknown as WebReadableStream<Uint8Array>);
    return { ...(await getStorageService().uploadStream(body, { ...upload, contentType })), contentType };
  }
  if (!config.enc.enableStorageEncryption) {
    throw new Error('The migration gateway stores downloaded files encrypted: it needs storage encryption on');
  }
  const { url, proxyClient } = egress();
  const target: SealEventTarget = {
    type: 'source-file',
    source: file.source,
    url: file.url,
    ...(file.source === 'slack' ? { authorization: `Bearer ${slackToken({ path: '', slackToken: file.slackToken })}` } : {}),
  };
  const { sealed } = await getEncryptionProvider().sealEvent({ proxyClient, target });
  const response = await fetch(`${url}/deliver-file`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sealed }),
    redirect: 'manual',
    signal: AbortSignal.timeout(EGRESS_FILE_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Egress proxy answered ${response.status} for a ${file.source} file`);
  const status = Number(response.headers.get('x-source-status'));
  if (!(status >= 200 && status < 300) || !response.body) {
    await response.body?.cancel();
    throw new SourceRequestError(file.source, status || 502, context);
  }
  const container = Readable.fromWeb(response.body as unknown as WebReadableStream<Uint8Array>);
  const contentType = upload.contentType || 'application/octet-stream';
  const stored = await withFileCaller({ proxyClient }, () => getStorageService().uploadStream(container, { ...upload, contentType }));
  return { ...stored, contentType };
}
