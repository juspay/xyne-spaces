import { randomUUID } from 'crypto';
import { z } from 'zod';
import { config } from '@/config/env';
import { getEncryptionProvider } from '@/services/encryption';
import { chatMessages, externalBody, sendExternal, type ExternalRequest, type ExternalResponse, type UnreadableChatMessage, type UnreadablePart, type UnreadableText } from '@/services/encryption/egress';
import { deriveFactsFromPlaintext } from '@/services/encryption/facts';
import { GATEWAY_ANSWERS, UnreadableString, derivedNames, sourceFieldNames, type ExtractorParams, type FieldFacts, type GatewayAnswerName } from '@xyne/spec';
import { holdsUnreadable } from '@/services/llm/unreadablePrompt';
import { isEncryptedBlob } from '@xyne/crypto/canvasBlob';
import type { ReplyCanvas, SealedCanvasReply } from '@/services/encryption';
import type { CanvasRefs } from '@/utils/canvasRef';
import { logger } from '@/utils/logger';
import { measureEncTransform } from '@/services/otel/transformRequestMetrics';
import { ysweetGetAsUpdate } from '@/utils/ysweetUtils';

/**
 * Call AI through the egress transit proxy (TRANSIT_PROXY_ENABLED), so the reply is never plaintext here: the
 * chat-completions request is sealed for the proxy by the encryption service (sealEvent, target
 * `ai-call` without a URL or key: it adds LiteLLM's own), the proxy's `POST /deliver` opens it, calls
 * LiteLLM and returns the answer with every string encrypted (CEK), and transformRequest turns
 * the reply into workspace-DEK ciphertext (apps manifest rule `POST /internal/call-ai/result`)
 * to store as-is.
 *
 * gatewayAnswerFacts / gatewayAnswerUnreadable do that conversion for any gateway reply, not only AI
 * (calendar, desk, mail, bot replies): they live here, where a reply may be converted
 * (scripts/validate-unreadable-boundaries.sh).
 *
 * runLlmOnGatewayForCanvas: Enc builds and seals the summary canvas; only its blob comes back.
 * No reply is ever decrypted here (there is no plaintext variant).
 *
 * Logs (`call_ai_gateway_*`) share one `gatewayCallId` per call. They carry sizes, key ids,
 * statuses and timings, never prompt or reply text.
 */

const LLM_TIMEOUT_MS = 16 * 60_000;
/** Workspace-DEK ciphertext; never transit ciphertext (`tk-`) or plaintext. */
const DEK_CIPHERTEXT = /^ENC:v\d+\|(?!tk-)[^|]+\|/;
const LLM_PATH = '/chat/completions';

export function isGatewayLlmEnabled(): boolean {
  return config.internal.transitProxyEnabled;
}

export interface GatewayLlmTask {
  /** For logs only. */
  operation: string;
  /** For logs only. */
  callId: string;
  /** Plain text, or UnreadableText when it holds sealed values (opened only inside the seal). */
  userPrompt: string | UnreadableText;
  systemPrompt?: string | UnreadableText;
  model: string;
  /** The call's workspace: the prompt goes out (and the reply comes back) under its DEK. */
  workspaceId: string;
  /**
   * A call's sealed transcript, filled in by the encryption service at the prompt's
   * `{{xyne:transcript:<nonce>}}` / `{{xyne:transcript_numbered:<nonce>}}` placeholders (this
   * `nonce` only): the backend never has it.
   */
  transcript?: { callId: string; sealed: string; nonce: string };
  abortSignal?: AbortSignal;
  canvasRefs?: CanvasRefs;
  replyCanvas?: ReplyCanvas;
}

interface GatewayRun {
  id: string;
  started: number;
  log: (event: string, fields?: Record<string, unknown>) => void;
  /** Logs `call_ai_gateway_failed` and returns the error to throw. */
  fail: (step: string, message: string, fields?: Record<string, unknown>) => Error;
}

const proxyClient = () => ({ role: 'egress', version: config.internal.transitProxyEgressKeyVersion }) as const;

/** `ENC:v1|<keyId>|…` → `<keyId>`; never the ciphertext itself. */
function keyIdOf(value: unknown): string {
  if (typeof value !== 'string') return typeof value;
  return /^ENC:v\d+\|([^|]+)\|/.exec(value)?.[1] ?? 'not_ciphertext';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The reply as workspace-DEK ciphertext. Throws on any failure; nothing it throws holds prompt or reply text. */
export async function runLlmOnGateway(task: GatewayLlmTask): Promise<string> {
  const run = begin(task, 'dek');
  const content = await callGateway(task, run);

  // A variable, not a literal: the public and private TransformRequestInput differ in `environment`.
  const input = {
    proxyClient: proxyClient(),
    method: 'POST',
    path: '/internal/call-ai/result',
    operation: 'callAi.result',
    body: { content },
    environment: config.env === 'production' ? 'production' : 'development',
    entityId: task.workspaceId,
    entityType: 'WORKSPACE',
  };
  const stepStarted = Date.now();
  let stored: unknown;
  try {
    const { body } = await measureEncTransform({ kind: 'gateway_answer', name: input.operation }, () => getEncryptionProvider().transformRequest(input));
    stored = (body as { content?: unknown }).content;
  } catch (error) {
    throw run.fail('reply_to_dek', errorMessage(error));
  }
  if (typeof stored !== 'string' || !DEK_CIPHERTEXT.test(stored)) {
    throw run.fail('reply_to_dek', 'Encryption service did not return workspace-DEK ciphertext', {
      replyKeyId: keyIdOf(stored),
      hint: 'is the apps manifest rule POST /internal/call-ai/result active (CLIENT_MANIFEST_VERSIONS apps=2)?',
    });
  }
  run.log('call_ai_gateway_reply_sealed', {
    replyDekKeyId: keyIdOf(stored),
    replyCiphertextLength: stored.length,
    ms: Date.now() - stepStarted,
  });
  run.log('call_ai_gateway_completed', { totalMs: Date.now() - run.started });
  return stored;
}

/**
 * The reply as facts (GATEWAY_ANSWERS[answer]), for outputs the backend only decides on (the
 * summary template choice): never opened here; the extractor parses it into bounded values.
 * Throws like runLlmOnGateway.
 */
export async function runLlmOnGatewayForFacts(task: GatewayLlmTask, answer: GatewayAnswerName): Promise<FieldFacts> {
  const run = begin(task, 'facts');
  const content = await callGateway(task, run);
  const stepStarted = Date.now();
  let facts: Record<string, FieldFacts>;
  try {
    facts = await gatewayAnswerFacts(answer, { status: 200, body: { content }, viaGateway: true }, task.workspaceId);
  } catch (error) {
    throw run.fail('reply_to_facts', errorMessage(error));
  }
  run.log('call_ai_gateway_reply_facts', { answer, ms: Date.now() - stepStarted });
  run.log('call_ai_gateway_completed', { totalMs: Date.now() - run.started });
  return facts.content ?? {};
}

/** the summary canvas Enc built from the reply, sealed for `replyCanvas`. Throws like runLlmOnGateway. */
export async function runLlmOnGatewayForCanvas(task: GatewayLlmTask & { replyCanvas: ReplyCanvas }): Promise<SealedCanvasReply> {
  const run = begin(task, 'canvas');
  const delivered = (await deliver(task, run)) as { rawSummary?: unknown } | null | undefined;
  if (!isEncryptedBlob(delivered?.rawSummary)) {
    // A legacy canvas (no key) comes back as a plain call-AI answer.
    throw run.fail('gateway_response', 'Reply is not a sealed canvas', { canvasId: task.replyCanvas.canvasId });
  }
  let answer: Omit<SealedCanvasReply, 'rawSummary'>;
  const { workspaceId, canvasId, compose: { inputs } } = task.replyCanvas;
  try {
    // without the live doc the summary still seals; an editor's browser applies it.
    const doc = await ysweetGetAsUpdate(canvasId).then(
      s => Buffer.from(s).toString('base64'),
      (error: unknown) => void logger.warn('[gateway-llm] summary canvas without its live doc', { canvasId, error: errorMessage(error) }),
    );
    // the proxy sealed the reply under the canvas key; only Enc opens it and calls the transformer.
    answer = await getEncryptionProvider().composeCanvas({
      workspaceId,
      canvasId,
      template: 'canvasSealedCallSummary',
      inputs: { ...inputs, reply: delivered.rawSummary as SealedCanvasReply['rawSummary'], ...(doc ? { doc } : {}) },
    });
  } catch (error) {
    throw run.fail('canvas_reply', errorMessage(error), { canvasId: task.replyCanvas.canvasId });
  }
  const mentions = answer.facts?.mentions;
  const markedItems = answer.markedItems;
  if (!isEncryptedBlob(answer.content) || !Array.isArray(mentions) || !Array.isArray(markedItems)) {
    throw run.fail('canvas_reply', 'Enc reply is not a sealed canvas', { canvasId: task.replyCanvas.canvasId });
  }
  run.log('call_ai_gateway_reply_sealed_canvas', { canvasId: task.replyCanvas.canvasId, mentions: mentions.length, markedItems: markedItems.length });
  run.log('call_ai_gateway_completed', { totalMs: Date.now() - run.started });
  return {
    content: answer.content as SealedCanvasReply['content'],
    facts: { mentions: mentions.filter((m): m is string => typeof m === 'string') },
    markedItems: markedItems.filter(i => isEncryptedBlob(i?.text) && typeof i.timestampSeconds === 'number' && typeof i.id === 'number'),
    rawSummary: delivered.rawSummary as SealedCanvasReply['rawSummary'],
    update: answer.update,
  };
}

function begin(task: GatewayLlmTask, replyAs: 'dek' | 'facts' | 'canvas'): GatewayRun {
  const id = `${task.callId}:${task.operation}:${randomUUID().slice(0, 8)}`;
  const base = { gatewayCallId: id, operation: task.operation, workspaceId: task.workspaceId, replyAs };
  const started = Date.now();
  return {
    id,
    started,
    log: (event, fields = {}) => logger.info(`[${task.callId}] ${event}`, { ...base, ...fields }),
    fail: (step, message, fields = {}) => {
      logger.error(`[${task.callId}] call_ai_gateway_failed`, {
        ...base,
        step,
        error: message,
        totalMs: Date.now() - started,
        ...fields,
      });
      return new Error(`${step}: ${message}`);
    },
  };
}

/** The egress proxy's `POST /deliver` with a sealed ai-call request (the encryption service's LiteLLM URL and key); the reply content as the proxy encrypted it (CEK). */
async function callGateway(task: GatewayLlmTask, run: GatewayRun): Promise<string> {
  const stepStarted = Date.now();
  const answer = (await deliver(task, run)) as
    | { choices?: { message?: { content?: unknown } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } }
    | undefined;
  const content = answer?.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || keyIdOf(content) === 'not_ciphertext') {
    throw run.fail('gateway_response', 'Reply content is missing or not transit ciphertext', {
      choices: answer?.choices?.length ?? 0,
      replyKeyId: keyIdOf(content),
    });
  }
  run.log('call_ai_gateway_llm_answered', {
    choices: answer?.choices?.length ?? 0,
    replyKeyId: keyIdOf(content),
    promptTokens: answer?.usage?.prompt_tokens,
    completionTokens: answer?.usage?.completion_tokens,
    ms: Date.now() - stepStarted,
  });
  return content;
}

/** Seals the request, posts it to the egress proxy's `POST /deliver`, and returns the LLM answer's body after a 2xx. */
async function deliver(task: GatewayLlmTask, run: GatewayRun): Promise<unknown> {
  const prompts: UnreadableChatMessage[] = [
    ...(task.systemPrompt ? [{ role: 'system' as const, content: task.systemPrompt }] : []),
    { role: 'user', content: task.userPrompt },
  ];
  // A sealed value goes as its own content part, as the value it holds (workspace-DEK
  // ciphertext): the encryption service opens it inside the seal. Plain prompts stay one string.
  const parts = prompts.flatMap((m): UnreadableText => (Array.isArray(m.content) ? (m.content as UnreadableText) : [m.content as UnreadablePart]));
  const sealedParts = holdsUnreadable(parts);
  const messages = chatMessages(prompts, sealedParts);
  run.log('call_ai_gateway_started', {
    model: task.model,
    messages: messages.length,
    promptChars: parts.reduce((n, part) => n + (typeof part === 'string' ? part.length : 0), 0),
    sealedParts,
    egressUrl: config.internal.transitProxyEgressUrl,
    egressKeyVersion: config.internal.transitProxyEgressKeyVersion,
    sealedTranscript: task.transcript ? task.transcript.sealed.length : 0,
  });
  if (task.transcript) {
    const prompt = parts.filter((part): part is string => typeof part === 'string').join('\n');
    run.log('e2ee: backend_llm_request_sealed', {
      transcriptInPrompt: 'placeholder_only',
      placeholders: prompt.split(`:${task.transcript.nonce}}}`).length - 1,
      sealedObjectBytes: task.transcript.sealed.length,
      // replyAs (in every line): 'dek' = stored as workspace ciphertext; 'plaintext' = read here
      // to build the detailed-summary canvas.
    });
  }

  // 1. Seal the chat-completions request for the proxy: the encryption service adds LiteLLM's URL
  // and key and encrypts it all to the proxy's key, so from here on it is ciphertext.
  let stepStarted = Date.now();
  let sealed: string;
  try {
    ({ sealed } = await getEncryptionProvider().sealEvent({
      proxyClient: proxyClient(),
      body: externalBody({ model: task.model, stream: false, messages }),
      target: { type: 'ai-call', path: LLM_PATH },
      // Enc checks every ref's (and the sealed transcript's) workspace against the event's.
      ...(sealedParts || task.transcript || task.canvasRefs || task.replyCanvas ? { workspaceId: task.workspaceId } : {}),
      ...(task.transcript ? { transcript: task.transcript } : {}),
      ...(task.canvasRefs ? { canvasRefs: task.canvasRefs.refs, canvasRefNonce: task.canvasRefs.nonce } : {}),
      ...(task.replyCanvas ? { replyCanvas: task.replyCanvas } : {}),
    }));
  } catch (error) {
    throw run.fail('seal_request', errorMessage(error), {
      hint: 'is LITELLM_TARGET set in the encryption service?',
    });
  }
  run.log('call_ai_gateway_request_sealed', { sealedKeyId: keyIdOf(sealed), llmPath: LLM_PATH, ms: Date.now() - stepStarted });

  // 2. The proxy's POST /deliver: it opens the seal, calls LiteLLM and encrypts the answer.
  stepStarted = Date.now();
  const timeout = AbortSignal.timeout(LLM_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${config.internal.transitProxyEgressUrl}/deliver`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sealed }),
      redirect: 'manual',
      signal: task.abortSignal ? AbortSignal.any([task.abortSignal, timeout]) : timeout,
    });
  } catch (error) {
    throw run.fail('gateway_request', errorMessage(error), { ms: Date.now() - stepStarted });
  }
  if (!response.ok) {
    // The proxy's own errors are short reasons, never prompt text.
    const detail = (await response.text().catch(() => '')).slice(0, 300);
    throw run.fail('gateway_response', `Egress proxy answered ${response.status}`, {
      status: response.status,
      detail,
      ms: Date.now() - stepStarted,
    });
  }
  let delivered: { status?: number; body?: unknown };
  try {
    delivered = (await response.json()) as typeof delivered;
  } catch (error) {
    // Reading can also time out or be aborted. A JSON parse error can quote the body: not logged.
    const reason = error instanceof SyntaxError ? 'Egress proxy answer is not JSON' : errorMessage(error);
    throw run.fail('gateway_response', reason, { ms: Date.now() - stepStarted });
  }
  const { status, body: answer } = delivered;
  if (typeof status !== 'number' || status < 200 || status >= 300) {
    // LiteLLM's error body comes back encrypted, so only its status is logged.
    throw run.fail('gateway_response', `LiteLLM answered ${status}`, { status, ms: Date.now() - stepStarted });
  }
  return answer;
}

/**
 * The facts the backend may read from an answer (GATEWAY_ANSWERS[name]), per answer field, never
 * the answer's text. Through the gateway the answer comes back encrypted for this lane (the
 * gateway always encrypts answers): the encryption service turns it into facts with the answer's
 * contract (transformRequest on the egress lane, apps manifest rule `POST <path>`). With the
 * gateway off nothing is encrypted, and the same extractors run here on the answer as it came.
 * Only the contract's fields are passed on; anything else in the answer is never read.
 */
/**
 * One request out (sendExternal), and its answer's facts (GATEWAY_ANSWERS[answer]) when it is a 2xx.
 * `wrap` turns an answer the contract cannot name (a list) into the contract's object. Through the
 * gateway the facts are read under `workspaceId`'s keys, so it is required then.
 */
export async function sendExternalForFacts(
  request: ExternalRequest,
  answer: GatewayAnswerName | null,
  workspaceId: string | undefined,
  wrap?: (body: unknown) => unknown,
): Promise<{ response: ExternalResponse; facts: Record<string, FieldFacts> }> {
  const response = await sendExternal(request);
  if (!answer || response.status < 200 || response.status >= 300) return { response, facts: {} };
  if (response.viaGateway && !workspaceId) {
    throw new Error(`${request.operation}: a gateway answer is read under a workspace's keys (workspaceId)`);
  }
  const body = wrap ? wrap(response.body) : response.body;
  return { response, facts: await gatewayAnswerFacts(answer, { ...response, body }, workspaceId ?? '') };
}

/** The strings at a contract path (`items[].summary`, split on `.`) in `value`, by indexed path. */
function stringsAt(value: unknown, steps: string[], at: string): Array<[string, string]> {
  if (steps.length === 0) return typeof value === 'string' ? [[at, value]] : [];
  if (!value || typeof value !== 'object') return [];
  const [step, ...rest] = steps;
  const list = step!.endsWith('[]');
  const key = list ? step!.slice(0, -2) : step!;
  const next = (value as Record<string, unknown>)[key];
  const here = at ? `${at}.${key}` : key;
  if (!list) return stringsAt(next, rest, here);
  return Array.isArray(next) ? next.flatMap((item, index) => stringsAt(item, rest, `${here}[${index}]`)) : [];
}

/** `value` cut down to `schema`'s object fields, at every depth (arrays item by item). */
function contractShaped(schema: z.ZodType, value: unknown): unknown {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) return contractShaped(schema.unwrap() as z.ZodType, value);
  if (schema instanceof z.ZodArray) return Array.isArray(value) ? value.map((item) => contractShaped(schema.element as z.ZodType, item)) : value;
  if (schema instanceof z.ZodObject) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const object = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(schema.shape as Record<string, z.ZodType>)
        .filter(([field]) => field in object)
        .map(([field, inner]) => [field, contractShaped(inner, object[field])]),
    );
  }
  return value;
}

/** `noScope`: the answer is read for no workspace and no user, with no scope token (ScopeTarget.noScope). */
export type GatewayAnswerOptions = { noScope?: boolean };

export async function gatewayAnswerFacts(
  name: GatewayAnswerName,
  response: ExternalResponse,
  workspaceId: string,
  extractorParams?: ExtractorParams,
  options: GatewayAnswerOptions = {},
): Promise<Record<string, FieldFacts>> {
  return (await gatewayAnswerUnreadable(name, response, workspaceId, extractorParams, options)).facts;
}

/** The values of an array field's items (`messages[2]`), each with its indexed path for its facts. */
export function answerItems(body: unknown, at: string): Array<{ path: string; raw: Record<string, unknown> }> {
  const list = at.split('.').reduce<unknown>((value, key) => (value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined), body);
  return (Array.isArray(list) ? list : []).map((raw, index) => ({
    path: `${at}[${index}]`,
    raw: raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {},
  }));
}

/** A shaped string fact of one answer field (`items[2].name`): undefined when absent or not a string. */
export function answerFact(facts: Record<string, FieldFacts>, path: string, name: 'externalId' | 'resourceName' | 'isoDateTime' | 'pageToken'): string | undefined {
  const value = (facts[path] as Record<string, unknown> | undefined)?.[name];
  return typeof value === 'string' ? value : undefined;
}

/**
 * gatewayAnswerFacts, plus the answer's fields as the workspace stores them: each a box holding
 * workspace-DEK ciphertext (the same transform-request call turns the lane's ciphertext into it),
 * to store as it is or to build a stored value from with compose. With the gateway off, each box
 * holds the answer's text as it came (nothing is encrypted then).
 */
export async function gatewayAnswerUnreadable(
  name: GatewayAnswerName,
  response: ExternalResponse,
  workspaceId: string,
  /** Public inputs a fact needs besides the text (verifiedIdToken's keys, audience and issuers). */
  extractorParams?: ExtractorParams,
  { noScope }: GatewayAnswerOptions = {},
): Promise<{ facts: Record<string, FieldFacts>; sealed: Record<string, UnreadableString> }> {
  const { path, contract } = GATEWAY_ANSWERS[name];
  const derived = derivedNames(contract);
  // Only the contract's own fields, at every depth: the rest of a large answer is never read.
  const body = (contractShaped(contract.schema, response.body) ?? {}) as Record<string, unknown>;
  // Every string at a source field's path, by its indexed path (`items[2].summary`), as facts are.
  const boxed = (values: Record<string, unknown>) =>
    Object.fromEntries(
      sourceFieldNames(contract).flatMap((field) =>
        stringsAt(values, field.split('.'), '').map(([at, value]) => [at, UnreadableString.make(value)] as const),
      ),
    );
  if (!response.viaGateway) {
    return { facts: deriveFactsFromPlaintext(body, derived, extractorParams)?.fields ?? {}, sealed: boxed(body) };
  }
  // A variable, not a literal: the public and private TransformRequestInput differ in `environment`.
  const input = {
    proxyClient: { role: 'egress', version: config.internal.transitProxyEgressKeyVersion } as const,
    method: 'POST',
    path,
    operation: `gatewayAnswers.${name}`,
    body,
    contractDerived: derived,
    ...(extractorParams ? { extractorParams } : {}),
    environment: config.env === 'production' ? 'production' : 'development',
    entityId: workspaceId,
    entityType: 'WORKSPACE',
    ...(noScope && { noScope: true }),
  };
  const { body: transformed, derived: facts } = await measureEncTransform({ kind: 'gateway_answer', name: input.operation }, () =>
    getEncryptionProvider().transformRequest(input),
  );
  return { facts: facts?.fields ?? {}, sealed: boxed((transformed ?? {}) as Record<string, unknown>) };
}
