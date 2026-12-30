import { Readable } from 'stream';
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
 * DLP tokens never leave: every string of the body goes out with each token as its placeholder
 * (`[PHONE]`). Real values go out only where a sender asks the seal for them itself (an app
 * event, a mail built by compose). Through the gateway the encryption service does this inside the seal, after it opens the
 * boxes; direct, it is done here (services/dlp/egress).
 *
 * The gateway opens only whole string values of the body, never ciphertext inside a longer string,
 * so text mixing plain parts and boxes is a UnreadableText list, kept apart until here (see chatMessages).
 */
import { UnreadableString, openForEgress } from '@xyne/spec';
import { assertHostIsExternal } from '@/utils/ssrfGuard';
import { stripDlpInValue } from '@xyne/transform/utils/dlpTokens';
import { config } from '@/config/env';
import { isKmsEnabled } from '@/config/kmsSecrets';
import { livekitDirect, livekitOrigin, type LivekitPair } from '@/services/encryption/livekitDirect';
import { getEncryptionProvider } from '@/services/encryption/provider';
import type { LivekitOperation, SealEventInput, SealEventTarget } from '@/services/encryption/types';
import { logger } from '@/utils/logger';
import { recordApiEgress } from '@/services/otel/apiMetrics';
import { applyDlpToBody, dlpEgressOptions, type DlpEgressCounts } from '@/services/dlp/egress';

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

/**
 * A seal-event `target` with each box replaced by the value it holds (a sealed access token for the `mail` target):
 * the encryption service opens it inside the seal, under the event's workspace, as it opens a body's values.
 */
export function sealTarget<T>(target: T): StoredValues<T> {
  return withStoredValues(target) as StoredValues<T>;
}

/** `T` with each UnreadableString as the stored string it is sent as (sealTarget). */
type StoredValues<T> = T extends UnreadableString ? string : T extends object ? { [K in keyof T]: StoredValues<T[K]> } : T;

/** The parts of a UnreadableText as the stored values, for a direct request (nothing is encrypted). */
function joinForDirect(text: UnreadableText): string {
  return text.map((part) => (part instanceof UnreadableString ? openForEgress(part) : part)).join('');
}

/**
 * A request's headers for the way it goes: an `Authorization` given as a UnreadableText stays parts (stored values,
 * a sealed token among them) through the gateway, which opens them inside the seal, and is joined direct.
 */
function requestHeaders(headers: ExternalRequest['direct']['headers'], viaGateway: boolean): Record<string, string | readonly string[]> {
  const out: Record<string, string | readonly string[]> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (typeof value === 'string') out[name] = value;
    else if (Array.isArray(value) && name.toLowerCase() === 'authorization') {
      out[name] = viaGateway ? (withStoredValues(value) as readonly string[]) : joinForDirect(value as UnreadableText);
    } else throw new Error(`Header ${name} must be a string: only Authorization may carry sealed parts`);
  }
  return out;
}

/**
 * The egress gateway did not deliver: its own status (400 the target is not acceptable, 413 the answer is over a size
 * cap, 502 the target did not answer) and its short reason (never request text).
 */
export class EgressGatewayRefusal extends Error {
  constructor(
    readonly operation: string,
    readonly targetType: string,
    readonly status: number,
    readonly reason: string,
  ) {
    super(`Egress gateway refused ${operation} (${targetType}) with status ${status}: ${reason}`);
    this.name = 'EgressGatewayRefusal';
  }
}

/** The gateway's status for an answer over its size caps. */
export const EGRESS_ANSWER_TOO_LARGE = 413;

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
export function externalBody(value: unknown, options: { keepDlpTokens?: boolean } = {}): string {
  const stored = withStoredValues(value);
  // DLP tokens in plain values go out as placeholders. Values that are still ciphertext are
  // handled by the gateway's seal, which does the same after it opens them. `keepDlpTokens`: the
  // caller restores real values itself afterwards (an app event that carries them), so the
  // tokens must still be there.
  return JSON.stringify(options.keepDlpTokens ? stored : stripDlpInValue(stored));
}

export interface ExternalRequest {
  /**
   * The request: its URL, method and headers (keys included) are the caller's, whether it goes
   * through the gateway or direct. The gateway is generic: nothing in it is per feature.
   * `Authorization` may be a UnreadableText (unreadableText`Bearer ${token}`): a token stored sealed, opened only
   * inside the seal (through the gateway) or joined as it is (direct, nothing encrypted). No other header may.
   */
  direct: { url: string; method?: string; headers?: Record<string, string | UnreadableText> };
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
  /** The workspace whose keys the sealed values are under (required when a box is in the body). */
  workspaceId?: string;
  /** Through the gateway, the answer comes back as one encrypted text (a whole resource stored sealed), not field by field. */
  replyAsText?: boolean;
  /**
   * Through the gateway, a successful answer's base64url `field` comes back as a transit file container
   * for the backend's lane (`{ file, size }`), to store sealed (uploadSealedFile). Gmail only.
   */
  replyFile?: { field: string };
  timeoutMs?: number;
  /** For logs and metrics only. */
  operation: string;
}

/**
 * Answer headers the backend may read (the gateway returns only these, in plain text): how to call
 * again (paging, rate limits, retry) and the user a token belongs to.
 */
export const SAFE_ANSWER_HEADERS = ['link', 'retry-after', 'x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset', 'x-ratelimit-used', 'x-ausername', 'location'] as const;

export interface ExternalResponse {
  status: number;
  body: unknown;
  /** The answer's SAFE_ANSWER_HEADERS it carried, lower-cased. */
  headers?: Record<string, string>;
  /** True when the request went through the gateway. */
  viaGateway: boolean;
  /** What happened to the DLP tokens in the body, when it held any: for the reveal log (auditDlpEgress). */
  dlp?: DlpEgressCounts;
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

/**
 * A LiveKit operation, done with our LiveKit API key pair (or `pair`: the webhooks' own). An `api` call's answer comes back as
 * sendExternal's; any other's is a LivekitAnswer.
 *
 * - Gateway on: the encryption service opens the pair, which this process holds only as ciphertext, and
 *   the transformer signs with it. An `api` call comes back sealed and the gateway sends it, as any request; a token or a
 *   webhook check is the encryption service's own answer and never reaches the gateway.
 * - Gateway off and encryption off (local, the public build): done here, with the plain pair.
 * - Gateway off but encryption on, or the pair is KMS ciphertext: it fails. It never falls back to
 *   signing here.
 */
export async function sendLivekit(
  operation: LivekitOperation,
  { body, workspaceId, timeoutMs, pair = config.livekit }: { body?: unknown; workspaceId?: string; timeoutMs: number; pair?: LivekitPair },
): Promise<ExternalResponse> {
  const name = operation.type === 'api' ? `livekit.${operation.service}.${operation.method}` : `livekit.${operation.type}`;
  const viaGateway = isEgressGatewayOn();
  let ok = false;
  try {
    if (!pair.apiKey || !pair.apiSecret) throw new Error('LiveKit needs LIVEKIT_API_KEY and LIVEKIT_API_SECRET');
    if (!viaGateway && config.enc.enableDbEncryption) throw new Error('LiveKit needs TRANSIT_PROXY_EGRESS_URL when encryption is on');
    // Under KMS the pair is left as ciphertext (kmsSecrets.ts), so signing with it would only get 401s.
    if (!viaGateway && isKmsEnabled()) throw new Error('LiveKit needs TRANSIT_PROXY_EGRESS_URL when SECRETS_KMS_KEY_NAME is set: the key pair is KMS ciphertext');
    const signal = AbortSignal.timeout(timeoutMs);
    if (!viaGateway) {
      const answer = await livekitDirect(operation, externalBody(body ?? {}), signal, pair);
      ok = answer.status < 400;
      return { ...answer, viaGateway: false };
    }
    const event: SealEventInput = {
      proxyClient: { role: 'egress', version: config.internal.transitProxyEgressKeyVersion },
      target: { type: 'livekit', url: livekitOrigin(), apiKey: pair.apiKey, apiSecret: pair.apiSecret, operation },
      body: externalBody(body ?? {}),
      ...(workspaceId ? { workspaceId } : {}),
    };
    if (operation.type !== 'api') {
      const answer = await getEncryptionProvider().answerLivekit(event);
      ok = true;
      return { status: 200, body: answer, viaGateway: false };
    }
    const { sealed } = await getEncryptionProvider().sealEvent(event);
    const response = await deliver(sealed, name, 'livekit', signal);
    ok = response.status < 400;
    return response;
  } finally {
    recordApiEgress({ operation: name, via: viaGateway ? 'gateway' : 'direct', status: ok ? 'ok' : 'error' });
  }
}

/** What `/deliver` answers: the target's status, body and headers, as the gateway reports them. */
export type GatewayDelivery = { status?: unknown; body?: unknown; headers?: unknown };

/**
 * `body` sealed for the egress gateway with `target` (the encryption service's seal-event) and
 * delivered through it: the target's answer as the gateway reports it, every header kept (for a
 * caller that stores them sealed). Throws EgressGatewayRefusal when the gateway refuses.
 */
export async function deliverThroughGateway(input: { operation: string; target: SealEventTarget; body: string; workspaceId?: string; signal: AbortSignal }): Promise<GatewayDelivery> {
  const { sealed } = await getEncryptionProvider().sealEvent({
    proxyClient: { role: 'egress', version: config.internal.transitProxyEgressKeyVersion },
    body: input.body,
    ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
    target: input.target,
  });
  return deliverSealed(sealed, input.operation, input.target.type, input.signal);
}

const SLACK_UPLOAD_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Sends one file to the address Slack gave for it, through the egress gateway: `file` is encrypted for the gateway,
 * which opens it chunk by chunk as it sends, and `size` is the file's own. The seal is for Slack's upload host only.
 */
export async function uploadSlackFile({ url, file, size, workspaceId }: { url: string; file: Readable; size: number; workspaceId: string }): Promise<void> {
  const operation = 'slack.files.upload';
  let ok = false;
  try {
    const { sealed } = await getEncryptionProvider().sealEvent({
      proxyClient: { role: 'egress', version: config.internal.transitProxyEgressKeyVersion },
      body: '{}',
      workspaceId,
      target: { type: 'slack-file', url },
    });
    const response = await fetch(`${config.internal.transitProxyEgressUrl}/deliver`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'x-egress-seal': sealed, 'x-file-size': String(size) },
      body: file,
      duplex: 'half',
      redirect: 'manual',
      signal: AbortSignal.timeout(SLACK_UPLOAD_TIMEOUT_MS),
    } as unknown as RequestInit);
    const text = await response.text().catch(() => '');
    if (!response.ok) throw new EgressGatewayRefusal(operation, 'slack-file', response.status, text.slice(0, 200));
    const { status } = JSON.parse(text) as { status?: number };
    if (status !== 200) throw new Error(`Slack upload failed: ${status}`);
    ok = true;
  } finally {
    file.destroy();
    recordApiEgress({ operation, via: 'gateway', status: ok ? 'ok' : 'error' });
  }
}

/**
 * The file at `url`, downloaded by the egress gateway and streamed back encrypted for storage as it arrives: the
 * backend never reads it. Throws unless the target answered 200.
 */
export async function downloadFileThroughGateway({ url, workspaceId, timeoutMs, operation }: { url: string; workspaceId: string; timeoutMs: number; operation: string }): Promise<Readable> {
  // The blocked-site list applies as it does to a direct download.
  await assertHostIsExternal(new URL(url).hostname);
  let ok = false;
  try {
    const { sealed } = await getEncryptionProvider().sealEvent({
      proxyClient: { role: 'egress', version: config.internal.transitProxyEgressKeyVersion },
      body: '{}',
      workspaceId,
      target: { type: 'request', url, method: 'GET', headers: {}, replyFile: { whole: true }, timeoutSecs: Math.ceil(timeoutMs / 1000) },
    });
    const response = await fetch(`${config.internal.transitProxyEgressUrl}/deliver`, {
      method: 'POST',
      headers: { 'x-egress-seal': sealed },
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new EgressGatewayRefusal(operation, 'request', response.status, text.slice(0, 200));
    }
    const status = response.headers.get('x-target-status');
    if (status !== '200' || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`HTTP ${status}`);
    }
    ok = true;
    return Readable.fromWeb(response.body as unknown as Parameters<typeof Readable.fromWeb>[0]);
  } finally {
    recordApiEgress({ operation, via: 'gateway', status: ok ? 'ok' : 'error' });
  }
}

/** Hands a seal to the gateway: the target's answer, with only its safe headers. */
async function deliver(sealed: string, operation: string, target: string, signal: AbortSignal): Promise<ExternalResponse> {
  const delivered = await deliverSealed(sealed, operation, target, signal);
  const headers = safeHeaders((name) => {
    const value = (delivered.headers as Record<string, unknown> | undefined)?.[name];
    return typeof value === 'string' ? value : null;
  });
  return { status: typeof delivered.status === 'number' ? delivered.status : 0, body: delivered.body, viaGateway: true, ...(headers ? { headers } : {}) };
}

/** Hands a seal to the gateway: what it reports of the target's answer. Throws EgressGatewayRefusal when it refuses. */
async function deliverSealed(sealed: string, operation: string, target: string, signal: AbortSignal): Promise<GatewayDelivery> {
  const response = await fetch(`${config.internal.transitProxyEgressUrl}/deliver`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sealed }),
    redirect: 'manual',
    signal,
  });
  const text = await response.text().catch(() => '');
  if (!response.ok) {
    // The proxy's own errors are short reasons, never request text.
    logger.warn('[egress] gateway refused the request', { operation, target, status: response.status });
    throw new EgressGatewayRefusal(operation, target, response.status, text.slice(0, 200));
  }
  try {
    return JSON.parse(text) as GatewayDelivery;
  } catch {
    throw new Error(`egress gateway answered ${response.status} with something that is not JSON`);
  }
}

async function sendExternalRequest(request: ExternalRequest): Promise<ExternalResponse> {
  const viaGateway = isEgressGatewayOn() && !request.inCluster;
  let stored = withStoredValues(request.body);
  let dlp: DlpEgressCounts | undefined;
  if (!viaGateway) {
    // Direct: the boxes hold text, so the tokens become placeholders here.
    const rewritten = await applyDlpToBody(stored, dlpEgressOptions(request.workspaceId, undefined), request.operation);
    stored = rewritten.body;
    if (rewritten.restored > 0 || rewritten.placeholders > 0) {
      dlp = { restored: rewritten.restored, placeholders: rewritten.placeholders, degraded: rewritten.degraded };
    }
  }
  if (viaGateway) {
    // Through the gateway the seal rewrites tokens after it opens the sealed values. The values
    // that are already plain here get their placeholders now as well, so a gateway whose DLP step
    // is off (or older) still never sends a token that the backend itself could see.
    stored = stripDlpInValue(stored);
  }
  const json = JSON.stringify(stored);
  // A raw body goes direct as its text; through the gateway as one JSON string, opened there.
  const body = request.rawBody && !viaGateway ? String(stored ?? '') : json;
  const timeout = AbortSignal.timeout(request.timeoutMs ?? config.internal.transitProxyEgressTimeoutMs);

  if (viaGateway) {
    const target: SealEventTarget = request.target ?? {
      type: 'request',
      url: request.direct.url,
      method: request.direct.method ?? 'POST',
      headers: { 'Content-Type': 'application/json', ...requestHeaders(request.direct.headers, true) },
      ...(request.timeoutMs ? { timeoutSecs: Math.ceil(request.timeoutMs / 1000) } : {}),
      ...(request.rawBody && { rawBody: true }),
      ...(request.replyAsText && { replyAsText: true }),
      ...(request.replyFile && { replyFile: request.replyFile }),
    };
    const { sealed, dlp: sealedDlp } = await getEncryptionProvider().sealEvent({
      proxyClient: { role: 'egress', version: config.internal.transitProxyEgressKeyVersion },
      body,
      ...(request.workspaceId ? { workspaceId: request.workspaceId } : {}),
      target,
    });
    const delivered = await deliver(sealed, request.operation, target.type, timeout);
    // What the seal did with DLP tokens (restored or replaced), for the egress record.
    return sealedDlp ? { ...delivered, dlp: sealedDlp } : delivered;
  }

  // With encryption on, a request out of the cluster goes only through the gateway, as sendLivekit does.
  if (!request.inCluster && config.enc.enableDbEncryption) {
    throw new Error(`${request.operation} needs TRANSIT_PROXY_EGRESS_URL when encryption is on`);
  }
  const method = request.direct.method ?? 'POST';
  // GET and HEAD carry no body (fetch refuses one), as the egress proxy sends none for GET.
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const response = await fetch(request.direct.url, {
    method,
    headers: { ...(hasBody ? { 'Content-Type': 'application/json' } : {}), ...(requestHeaders(request.direct.headers, false) as Record<string, string>) },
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
  const headers = safeHeaders((name) => response.headers.get(name));
  return { status: response.status, body: parsed, viaGateway: false, ...(headers ? { headers } : {}), ...(dlp && { dlp }) };
}

/** The SAFE_ANSWER_HEADERS `get` finds, or undefined when none: the same list either way out. */
function safeHeaders(get: (name: string) => string | null): Record<string, string> | undefined {
  const found = SAFE_ANSWER_HEADERS.flatMap((name) => {
    const value = get(name);
    return typeof value === 'string' && value.length <= 2048 ? [[name, value] as const] : [];
  });
  return found.length > 0 ? Object.fromEntries(found) : undefined;
}
