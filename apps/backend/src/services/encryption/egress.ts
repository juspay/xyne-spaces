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
 * - A request with an outbound credential (`sendWithCredential`) goes through the gateway only: the
 *   URL host and the login belong to the encryption service, so there is no direct way.
 *
 * The gateway opens only whole string values of the body, never ciphertext inside a longer string,
 * so text mixing plain parts and boxes is a SealedText list, kept apart until here (see chatMessages).
 */
import { UnreadableString, openForEgress } from '@xyne/spec';
import { config } from '@/config/env';
import { getEncryptionProvider } from '@/services/encryption/provider';
import type { OutboundMethod, SealEventTarget } from '@/services/encryption/types';
import { outboundPendingRequests } from '@/services/encryption/outboundPendingRequests';
import { logger } from '@/utils/logger';
import { recordApiEgress } from '@/services/otel/apiMetrics';

/** One part of a text: plain, or a sealed value. */
export type SealedPart = string | UnreadableString;

/** A text made of plain parts and sealed values, joined only where it leaves the backend. */
export type SealedText = readonly SealedPart[];

/**
 * A SealedText from a template: sealedText`Summarise ${message.content} for ${userName}`.
 * Nothing is opened; the parts stay apart.
 */
export function sealedText(strings: TemplateStringsArray, ...values: (SealedPart | SealedText | null | undefined)[]): SealedText {
  const parts: SealedPart[] = [];
  strings.forEach((text, index) => {
    if (text) parts.push(text);
    if (index >= values.length) return;
    const value = values[index];
    if (value === null || value === undefined) return;
    if (Array.isArray(value)) parts.push(...(value as SealedText));
    else parts.push(value as SealedPart);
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

/** The parts of a SealedText as the stored values, for a direct request (nothing is encrypted). */
function joinForDirect(text: SealedText): string {
  return text.map((part) => (part instanceof UnreadableString ? openForEgress(part) : part)).join('');
}

export type ChatRole = 'system' | 'user' | 'assistant';
export type SealedChatMessage = { role: ChatRole; content: SealedText | SealedPart };

/**
 * Chat-completions messages for the way the request goes: through the gateway each box is its own
 * text content part (the gateway opens whole values only); direct, the parts are one string.
 */
export function chatMessages(messages: readonly SealedChatMessage[], viaGateway: boolean): unknown[] {
  return messages.map(({ role, content }) => {
    const parts: SealedText = Array.isArray(content) ? (content as SealedText) : [content as SealedPart];
    if (!viaGateway) return { role, content: joinForDirect(parts) };
    // Adjacent plain parts are merged; each box is a part of its own.
    const out: { type: 'text'; text: SealedPart }[] = [];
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

async function sendExternalRequest(request: ExternalRequest): Promise<ExternalResponse> {
  const body = JSON.stringify(withStoredValues(request.body));
  const timeout = AbortSignal.timeout(request.timeoutMs ?? config.internal.transitProxyEgressTimeoutMs);

  if (isEgressGatewayOn() && !request.inCluster) {
    const target: SealEventTarget = request.target ?? {
      type: 'request',
      url: request.direct.url,
      method: request.direct.method ?? 'POST',
      headers: { 'Content-Type': 'application/json', ...request.direct.headers },
      ...(request.timeoutMs ? { timeoutSecs: Math.ceil(request.timeoutMs / 1000) } : {}),
    };
    return deliverViaGateway({ operation: request.operation, target, body, workspaceId: request.workspaceId, signal: timeout });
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

/**
 * One request through the egress gateway: sealed by the encryption service (`seal-event`), then
 * posted to the gateway's `/deliver`, which sends it. The gateway's own refusals throw; the
 * target's answer (any status) is returned.
 */
async function deliverViaGateway(input: { operation: string; target: SealEventTarget; body: string; workspaceId?: string; signal: AbortSignal }): Promise<ExternalResponse> {
  const { sealed } = await getEncryptionProvider().sealEvent({
    proxyClient: { role: 'egress', version: config.internal.transitProxyEgressKeyVersion },
    body: input.body,
    ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
    target: input.target,
  });
  const response = await fetch(`${config.internal.transitProxyEgressUrl}/deliver`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sealed }),
    redirect: 'manual',
    signal: input.signal,
  });
  const text = await response.text().catch(() => '');
  if (!response.ok) {
    // The proxy's own errors are short reasons, never request text.
    logger.warn('[egress] gateway refused the request', { operation: input.operation, target: input.target.type, status: response.status });
    throw new Error(`Egress gateway refused ${input.operation} (${input.target.type}) with status ${response.status}: ${text.slice(0, 200)}`);
  }
  const delivered = JSON.parse(text) as { status?: unknown; body?: unknown };
  return { status: typeof delivered.status === 'number' ? delivered.status : 0, body: delivered.body, viaGateway: true };
}

/** A request with an outbound credential: the backend names the credential, never its URL host or login. */
export interface CredentialRequest {
  /** The credential's name, registered in the encryption service for this system and the workspace's org. */
  credential: string;
  /** This system's resource or API that needs the credential, e.g. `desk.jira.sync` (a-z 0-9 . _ -). */
  purpose: string;
  /** The workspace the request is for: decides the credential's org, and whose sealed values the body may carry. */
  workspaceId: string;
  /** GET when not given. */
  method?: OutboundMethod;
  /** Under the credential's base URL, starting with `/`, with its query. */
  path: string;
  /** Extra headers (never Authorization: the credential sets it). */
  headers?: Record<string, string>;
  /** The JSON body, boxes included; ignored for GET. */
  body?: unknown;
  timeoutMs?: number;
  /** For logs and metrics only. */
  operation: string;
}

/**
 * Sends a request with an outbound credential, through the egress gateway only.
 *
 * 1. Records the request under a fresh one-time id (outboundPendingRequests).
 * 2. The encryption service checks this system's mesh identity, finds the credential for the
 *    workspace's org, checks its expiry, and asks the backend to confirm the id
 *    (`POST /internal/outbound/verify`); then it adds the URL host and login inside the seal.
 * 3. The gateway sends it once (the seal is single-use) and returns the answer, every string
 *    encrypted for the backend's lane.
 */
export async function sendWithCredential(request: CredentialRequest): Promise<ExternalResponse> {
  if (!isEgressGatewayOn()) {
    throw new Error(`${request.operation}: a request with an outbound credential needs the egress gateway (TRANSIT_PROXY_EGRESS_URL)`);
  }
  const method = request.method ?? 'GET';
  // The encryption service requires a JSON body; GET sends none to the target.
  const body = externalBody(method === 'GET' ? {} : (request.body ?? {}));
  const requestId = await outboundPendingRequests.register({
    credential: request.credential,
    purpose: request.purpose,
    workspaceId: request.workspaceId,
    method,
    path: request.path,
    body,
  });
  const target: SealEventTarget = {
    type: 'credential',
    name: request.credential,
    purpose: request.purpose,
    requestId,
    path: request.path,
    method,
    ...(request.headers ? { headers: request.headers } : {}),
    ...(request.timeoutMs ? { timeoutSecs: Math.min(900, Math.max(1, Math.ceil(request.timeoutMs / 1000))) } : {}),
  };
  let ok = false;
  try {
    const signal = AbortSignal.timeout(request.timeoutMs ?? config.internal.transitProxyEgressTimeoutMs);
    const response = await deliverViaGateway({ operation: request.operation, target, body, workspaceId: request.workspaceId, signal });
    ok = response.status < 400;
    return response;
  } finally {
    recordApiEgress({ operation: request.operation, via: 'gateway', status: ok ? 'ok' : 'error' });
  }
}
