/**
 * The way a sealed value (UnreadableString) leaves the backend for another service: an AI model, a
 * mail / calendar / chat provider, an app's webhook. Callers build the request with the boxes in
 * it; this module is the one place their bodies open them.
 *
 * - Egress proxy on (TRANSIT_PROXY_EGRESS_URL set): the request is sealed by the encryption service
 *   (`seal-event`) and delivered by the egress proxy (`POST /deliver`). A box goes out as the value
 *   it holds, which is workspace-DEK ciphertext when the row was read encrypted; the encryption
 *   service decrypts it inside the seal, so the text exists only there and at the target. A target
 *   the gateway does not support is refused by it: there is no direct fallback.
 * - Egress proxy off (local, the public build: nothing is encrypted): the request goes direct, with
 *   the text the boxes hold, as webhooks and call AI already do.
 *
 * The gateway opens only whole string values of the body, never ciphertext inside a longer string,
 * so text mixing plain parts and boxes is a UnreadableText list, kept apart until here (see chatMessages).
 */
import { UnreadableString, openForEgress } from '@xyne/spec';
import { config } from '@/config/env';
import { getEncryptionProvider } from '@/services/encryption/provider';
import { randomBytes } from 'crypto';
import type { SealEventTarget, StoredFileRef } from '@/services/encryption/types';
import { logger } from '@/utils/logger';
import { recordApiEgress } from '@/services/otel/apiMetrics';

/** One part of a text: plain, or a sealed value. */
export type UnreadablePart = string | UnreadableString;

/** A text made of plain parts and sealed values, joined only where it leaves the backend. */
export type UnreadableText = readonly UnreadablePart[];

/**
 * A UnreadableText from a template: unreadableText`Summarise ${message.content} for ${userName}`.
 * Nothing is opened; the parts stay apart.
 */
export function unreadableText(strings: TemplateStringsArray, ...values: (UnreadablePart | UnreadableText | null | undefined)[]): UnreadableText {
  const parts: UnreadablePart[] = [];
  strings.forEach((text, index) => {
    if (text) parts.push(text);
    if (index >= values.length) return;
    const value = values[index];
    if (value === null || value === undefined) return;
    if (Array.isArray(value)) parts.push(...(value as UnreadableText));
    else parts.push(value as UnreadablePart);
  });
  return parts;
}

/** Whether external requests go through the egress gateway. */
export function isEgressGatewayOn(): boolean {
  return Boolean(config.internal.transitProxyEgressUrl);
}

/** `value` with every box replaced by the value it holds (deep): the request body as sent. */
function withStoredValues(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value instanceof UnreadableString) return openForEgress(value);
  if (!value || typeof value !== 'object' || seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => withStoredValues(item, seen));
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withStoredValues(item, seen)]));
}

/** The parts of a UnreadableText as the stored values, for a direct request (nothing is encrypted). */
function joinForDirect(text: UnreadableText): string {
  return text.map((part) => (part instanceof UnreadableString ? openForEgress(part) : part)).join('');
}

export type ChatRole = 'system' | 'user' | 'assistant';
export type UnreadableChatMessage = { role: ChatRole; content: UnreadableText | UnreadablePart };

/**
 * Chat-completions messages for the way the request goes: through the gateway each box is its own
 * text content part (the gateway opens whole values only); direct, the parts are one string.
 */
export function chatMessages(messages: readonly UnreadableChatMessage[], viaGateway: boolean): unknown[] {
  return messages.map(({ role, content }) => {
    const parts: UnreadableText = Array.isArray(content) ? (content as UnreadableText) : [content as UnreadablePart];
    if (!viaGateway) return { role, content: joinForDirect(parts) };
    // Adjacent plain parts are merged; each box is a part of its own.
    const out: { type: 'text'; text: UnreadablePart }[] = [];
    for (const part of parts) {
      const last = out[out.length - 1];
      if (typeof part === 'string' && last && typeof last.text === 'string') last.text += part;
      else out.push({ type: 'text', text: part });
    }
    return { role, content: out };
  });
}

/**
 * The JSON body of a request that leaves the backend, for senders that seal or sign it themselves
 * (app webhooks: eventSubscriptionUtils, api/app-management/channel/commands.controller): every box as the value it holds,
 * which is workspace-DEK ciphertext the egress gateway opens inside its seal when it is on, or the
 * text when nothing is encrypted. Each box must be a whole JSON value.
 */
export function externalBody(value: unknown): string {
  return JSON.stringify(withStoredValues(value));
}

export interface ExternalRequest {
  /**
   * The request: its URL, method and headers (keys included) are the caller's, whether it goes
   * through the gateway or direct. The gateway is generic: nothing in it is per feature.
   */
  direct: { url: string; method?: string; headers?: Record<string, string> };
  /**
   * One of our own in-cluster services (Claw): always sent direct, never through the gateway,
   * which only delivers to public https hosts. The body's boxes go as the values they hold, as
   * they did before the gateway existed. Claw will register as an encryption client and the
   * backend will turn these values from DEK into Claw's CEK through the encryption service before
   * calling it; that flow is separate work.
   */
  inCluster?: boolean;
  /** Only for the named targets (webhook, ai-call, gmail); otherwise built from `direct`. */
  target?: SealEventTarget;
  /** The JSON body, boxes included. */
  body: unknown;
  /**
   * The body is one value (a string or an UnreadableString) sent as its text, not as JSON: a
   * webhook's raw body. Through the gateway it is opened there (`rawBody` request target).
   */
  rawBody?: boolean;
  /**
   * Instead of `body`: bytes the gateway sends decoded, given as base64 text (an upload session's
   * chunk of a stored file, `storedFileToken` where the stored file's bytes go).
   */
  base64Body?: string;
  /**
   * Stored files (a mail's attachments) the gateway's seal fills into the body as base64 where
   * `{{xyne:file:<nonce>:N}}` stands (see storedFileToken). Only through the gateway: the backend
   * cannot open them, so without it the request is refused.
   */
  storedFiles?: { nonce: string; refs: StoredFileRef[] };
  /** Forces the gateway's `/deliver-file` (larger body limit), for a mail that carried a stored file. */
  fileRequest?: boolean;
  /** The workspace whose keys the sealed values are under (required when a box is in the body). */
  workspaceId?: string;
  timeoutMs?: number;
  /** For logs and metrics only. */
  operation: string;
}

export interface ExternalResponse {
  status: number;
  body: unknown;
  /** True when the request went through the gateway. */
  viaGateway: boolean;
}

/** Sends one request out: through the egress gateway when it is on, direct when it is off. */
export async function sendExternal(request: ExternalRequest): Promise<ExternalResponse> {
  const via = request.inCluster ? 'in_cluster' : isEgressGatewayOn() ? 'gateway' : 'direct';
  let ok = false;
  try {
    const response = await sendExternalRequest(request);
    ok = response.status < 400;
    return response;
  } finally {
    recordApiEgress({ operation: request.operation, via, status: ok ? 'ok' : 'error' });
  }
}

/** Where stored file `index` of a request goes in its body (as base64). */
export function storedFileToken(nonce: string, index: number): string {
  return `{{xyne:file:${nonce}:${index}}}`;
}

/** A fresh nonce for a request's stored-file tokens. */
export function storedFileNonce(): string {
  return randomBytes(18).toString('base64url');
}

async function sendExternalRequest(request: ExternalRequest): Promise<ExternalResponse> {
  if ((request.storedFiles || request.base64Body !== undefined) && (!isEgressGatewayOn() || request.inCluster)) {
    throw new Error(`${request.operation}: a stored file goes out only through the egress gateway`);
  }
  const json = JSON.stringify(withStoredValues(request.body));
  // A raw body goes direct as its text; through the gateway as one JSON string, opened there.
  const body =
    request.base64Body ?? (request.rawBody && !(isEgressGatewayOn() && !request.inCluster) ? String(withStoredValues(request.body) ?? '') : json);
  const timeout = AbortSignal.timeout(request.timeoutMs ?? config.internal.transitProxyEgressTimeoutMs);

  if (isEgressGatewayOn() && !request.inCluster) {
    const target: SealEventTarget = request.target ?? {
      type: 'request',
      url: request.direct.url,
      method: request.direct.method ?? 'POST',
      headers: { 'Content-Type': 'application/json', ...request.direct.headers },
      ...(request.timeoutMs ? { timeoutSecs: Math.ceil(request.timeoutMs / 1000) } : {}),
      ...(request.rawBody && { rawBody: true }),
    };
    const { sealed } = await getEncryptionProvider().sealEvent({
      proxyClient: { role: 'egress', version: config.internal.transitProxyEgressKeyVersion },
      body,
      ...(request.workspaceId ? { workspaceId: request.workspaceId } : {}),
      target,
      ...(request.storedFiles && { storedFiles: request.storedFiles.refs, storedFileNonce: request.storedFiles.nonce }),
      ...(request.base64Body !== undefined && { bodyEncoding: 'base64' as const }),
    });
    const response = await fetch(`${config.internal.transitProxyEgressUrl}/${request.storedFiles || request.fileRequest ? 'deliver-file' : 'deliver'}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sealed }),
      redirect: 'manual',
      signal: timeout,
    });
    const text = await response.text().catch(() => '');
    if (!response.ok) {
      // The proxy's own errors are short reasons, never request text.
      logger.warn('[egress] gateway refused the request', { operation: request.operation, target: target.type, status: response.status });
      throw new Error(`Egress gateway refused ${request.operation} (${target.type}) with status ${response.status}: ${text.slice(0, 200)}`);
    }
    const delivered = JSON.parse(text) as { status?: unknown; body?: unknown };
    return { status: typeof delivered.status === 'number' ? delivered.status : 0, body: delivered.body, viaGateway: true };
  }

  const method = request.direct.method ?? 'POST';
  // GET and HEAD carry no body (fetch refuses one), as the egress proxy sends none for GET.
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const response = await fetch(request.direct.url, {
    method,
    headers: { ...(hasBody ? { 'Content-Type': 'application/json' } : {}), ...request.direct.headers },
    ...(hasBody ? { body } : {}),
    redirect: 'manual',
    signal: timeout,
  });
  const text = await response.text().catch(() => '');
  let parsed: unknown = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // Not JSON: returned as text.
  }
  return { status: response.status, body: parsed, viaGateway: false };
}
