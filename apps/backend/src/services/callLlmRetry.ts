import { randomBytes } from 'crypto';
// import { Agent, LLMClient, createUserMessage } from '@framework'; // framework removed
import { config } from '@/config/env';
// import { extractAgentContent } from '@/utils/agentUtils';
import { logger } from '@/utils/logger';
import { sanitizeForLog } from '@/middleware/decryptionMiddleware';
import { repositories } from '@/database/repositories';
// import { orgLLMCredentialService } from '@/services/orgLLMCredentialService';
// import { OrgLLMServiceAccountPurpose } from '@xyne/shared';
import { isGatewayLlmEnabled, runLlmOnGateway, runLlmOnGatewayForCanvas, runLlmOnGatewayForFacts, runLlmOnGatewayForPlaintext, gatewayAnswerFacts } from '@/services/callAi/gatewayLlm';
import type { FieldFacts, GatewayAnswerName } from '@xyne/spec';
import { isDirectLlmConfigured, runLlmDirect } from '@/services/callAi/directLlm';
import type { SealedText } from '@/services/encryption/egress';
import type { ReplyCanvas, SealedCanvasReply } from '@/services/encryption';
import type { CanvasRefs } from '@/utils/canvasRef';

/**
 * Call AI engines, picked by TRANSIT_PROXY_ENABLED:
 * - on: the egress transit proxy (gatewayLlm). A task marked `sealed` gets its reply as
 *   workspace-DEK ciphertext to store as-is; the detailed-summary canvas operations
 *   (PLAINTEXT_GATEWAY_OPERATIONS) get theirs decrypted. Any other task needs the reply as
 *   plaintext the backend must not hold, so it is skipped.
 * - off: LiteLLM directly (directLlm), plaintext.
 */

const DEFAULT_MODEL = 'glm-latest';

/** Shape formerly produced by utils/agentUtils' extractAgentContent. */
type ExtractedContent =
  | { ok: true; content: string }
  | { ok: false; reason: 'bad_status' | 'no_assistant_message' | 'empty_content'; status?: string };

export type StreamingLlmFailureReason =
  | 'cancelled'
  | 'empty_content'
  | 'litellm_credentials_missing'
  | 'exception';

export type StreamingLlmResult =
  | { ok: true; content: string }
  | { ok: false; reason: StreamingLlmFailureReason; error?: string };

/** executeLlmFacts' result: the reply's facts, never its text. */
export type LlmFactsResult =
  | { ok: true; facts: FieldFacts }
  | { ok: false; reason: StreamingLlmFailureReason; error?: string };

// Per-user recording-summary model tier. 'fast' (default) uses
// config.llm.callRecordingFastLitellmModel; 'thinking' uses callRecordingThinkingLitellmModel.
export type SummaryModelType = 'fast' | 'thinking';

/** Resolve the litellm model name for a summary model tier. */
export function resolveSummaryModel(modelType: SummaryModelType | undefined): string {
  return modelType === 'thinking'
    ? config.llm.callRecordingThinkingLitellmModel || DEFAULT_MODEL
    : config.llm.callRecordingFastLitellmModel || DEFAULT_MODEL;
}

/** A prompt: plain text, or SealedText when it holds sealed values (a channel's prompt, a call title). */
export type CallPrompt = string | SealedText;

export interface ExecuteStreamingLlmOptions {
  userPrompt: CallPrompt;
  systemPrompt?: CallPrompt;
  operation: string;
  callId?: string;
  /**
   * Resolve org LLM credentials for this user instead of the call's creator. Needed
   * when there is no real call behind the request (e.g. a template-selection preview).
   */
  userId?: string;
  abortSignal?: AbortSignal;
  /**
   * Which model tier to use for this request: 'fast' (default) or 'thinking'.
   * Overrides the streaming client's default model per request.
   */
  modelType?: SummaryModelType;
  /**
   * Invoked as content deltas arrive, with the full text accumulated so far.
   * Lets a caller render partial output live (e.g. stream into a canvas).
   * Errors thrown here are swallowed so they never interrupt generation;
   * throttling is the caller's responsibility.
   */
  onDelta?: (accumulatedContent: string) => void | Promise<void>;
  /** canvasRef tokens in the prompt: the egress proxy fills in keyed canvas text. Gateway only. */
  canvasRefs?: CanvasRefs;
  replyCanvas?: SummaryReplyCanvas;
  /**
   * The call's transcript is sealed: the prompt carries only its placeholders, and the
   * encryption service fills them in on the way to the egress proxy. Gateway only, and only with
   * `replyCanvas` (a reply to it is never decrypted here); never direct. executeLlmFacts takes it
   * too: the reply comes back only as its answer contract's bounded facts.
   */
  sealedTranscript?: { workspaceId: string; transcript: SealedTranscriptInput };
}

/**
 * Gateway only: Enc builds the summary canvas from the reply and seals it. On success the
 * result is set on `sealed` and `content` is '': the backend never gets the text.
 */
export type SummaryReplyCanvas = ReplyCanvas & { sealed?: SealedCanvasReply };

export interface CallLlmOptions {
  modelType?: SummaryModelType;
  /**
   * The caller only stores the reply. With the transit proxy it then comes back as
   * workspace-DEK ciphertext of `workspaceId`.
   */
  sealed?: { workspaceId: string; transcript?: SealedTranscriptInput };
}

/**
 * A call's sealed transcript for the prompt: the agent's object as stored, which the backend
 * cannot open. The prompt carries sealedTranscriptPlaceholder / sealedTranscriptNumberedPlaceholder
 * where it goes, and the encryption service fills them inside the seal (gatewayLlm). Gateway only:
 * there is no plaintext to send LiteLLM directly.
 *
 * `nonce` is fresh per run (newSealedTranscriptNonce) and only tokens carrying it are filled in, so
 * text a user typed (a message, a title, a canvas) can never be taken for a placeholder.
 */
export type SealedTranscriptInput = { callId: string; sealed: string; nonce: string };

/** A fresh nonce for one run's placeholders, as for canvasRef tokens (utils/canvasRef). */
export const newSealedTranscriptNonce = (): string => randomBytes(16).toString('base64url');

/** Where the prompt takes a sealed transcript (filled in by the encryption service, never here). */
export const sealedTranscriptPlaceholder = (t: Pick<SealedTranscriptInput, 'nonce'>): string =>
  `{{xyne:transcript:${t.nonce}}}`;
/**
 * Where the prompt takes the call's earlier meetings (`earlierTranscripts` of the seal), filled in
 * by the encryption service only when it opened some.
 */
export const sealedEarlierTranscriptsPlaceholder = (t: Pick<SealedTranscriptInput, 'nonce'>): string =>
  `{{xyne:earlier_transcripts:${t.nonce}}}`;
/** An earlier meeting's sealed transcript for the prompt: `label` heads it (its date, never content). */
export type SealedEarlierTranscript = { callId: string; sealed: string; label: string };
/** Same, numbered `[n] [mm:ss] Speaker: text` for citations (numberTranscriptSegments). */
export const sealedTranscriptNumberedPlaceholder = (t: Pick<SealedTranscriptInput, 'nonce'>): string =>
  `{{xyne:transcript_numbered:${t.nonce}}}`;

const failedResult = (status: string): ExtractedContent =>
  ({
    ok: false,
    reason: 'bad_status',
    status,
  }) as ExtractedContent;

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

function llmUnavailable(operation: string, callId: string | undefined, reason: string): ExtractedContent {
  logger.warn(`[${sanitizeForLog(callId || 'unknown')}] ${operation}_skipped`, { reason });
  return failedResult('llm_unavailable');
}

/** A non-streaming call LLM task on the engine TRANSIT_PROXY_ENABLED picks (see the top of this file). */
export async function executeCallLlmWithRetry(
  _createAgent: () => unknown,
  buildPrompt: () => CallPrompt,
  operation: string,
  callId: string,
  buildSystemPrompt?: () => CallPrompt | undefined,
  options: CallLlmOptions = {},
): Promise<ExtractedContent> {
  const builtSystemPrompt = buildSystemPrompt?.();
  const systemPrompt =
    typeof builtSystemPrompt === 'string' ? builtSystemPrompt.trim() || undefined : builtSystemPrompt;
  const userPrompt = buildPrompt();
  if (isGatewayLlmEnabled()) {
    return options.sealed
      ? runSealedOnGateway(operation, callId, userPrompt, systemPrompt, options.sealed.workspaceId, options.modelType, options.sealed.transcript)
      : llmUnavailable(operation, callId, 'needs_plaintext_reply');
  }
  if (options.sealed?.transcript) {
    return llmUnavailable(operation, callId, 'sealed_transcript_needs_gateway');
  }
  return runDirect(operation, callId, userPrompt, systemPrompt, options.modelType);
}

async function runSealedOnGateway(
  operation: string,
  callId: string,
  userPrompt: CallPrompt,
  systemPrompt: CallPrompt | undefined,
  workspaceId: string,
  modelType: SummaryModelType | undefined,
  transcript?: SealedTranscriptInput,
): Promise<ExtractedContent> {
  try {
    const content = await runLlmOnGateway({
      operation,
      callId: callId || 'unknown',
      userPrompt,
      systemPrompt,
      model: resolveSummaryModel(modelType),
      workspaceId,
      transcript,
    });
    return { ok: true, content };
  } catch (error) {
    logger.warn(`[${sanitizeForLog(callId || 'unknown')}] ${operation}_gateway_failed`, { engine: 'gateway', error: errorMessage(error) });
    return failedResult('gateway_failed');
  }
}

async function runDirect(
  operation: string,
  callId: string | undefined,
  userPrompt: CallPrompt,
  systemPrompt: CallPrompt | undefined,
  modelType: SummaryModelType | undefined,
): Promise<ExtractedContent> {
  if (!isDirectLlmConfigured()) {
    return llmUnavailable(operation, callId, 'litellm_not_configured');
  }
  try {
    const content = await runLlmDirect({ userPrompt, systemPrompt, model: resolveSummaryModel(modelType) });
    return { ok: true, content };
  } catch (error) {
    logger.warn(`[${sanitizeForLog(callId || 'unknown')}] ${operation}_direct_failed`, { engine: 'direct', error: errorMessage(error) });
    return failedResult('direct_failed');
  }
}

/** Same as executeCallLlmWithRetry for best-effort extras such as labels and tickets. */
export async function executeCallLlmOnce(
  _createAgent: () => unknown,
  prompt: CallPrompt,
  operation: string,
  callId: string | undefined,
): Promise<ExtractedContent> {
  return isGatewayLlmEnabled()
    ? llmUnavailable(operation, callId, 'needs_plaintext_reply')
    : runDirect(operation, callId, prompt, undefined, undefined);
}

/**
 * A "streaming" call LLM task. Neither engine streams text back, so `onDelta` fires once with
 * the complete content.
 */
export async function executeStreamingLlmRequest(
  options: ExecuteStreamingLlmOptions,
): Promise<StreamingLlmResult> {
  const callId = options.callId || 'unknown';
  if (options.sealedTranscript) {
    // Never direct to LiteLLM (there is no plaintext transcript here to send), and never a reply
    // decrypted here: a prompt holding the transcript could have the reply repeat it. Only the
    // summary canvas Enc builds and seals (`replyCanvas`) carries such a reply.
    if (isGatewayLlmEnabled() && options.replyCanvas) return runCanvasOnGateway(options, options.replyCanvas);
    const reason = isGatewayLlmEnabled() ? 'sealed_transcript_needs_reply_canvas' : 'sealed_transcript_needs_gateway';
    logger.warn(`[${sanitizeForLog(callId)}] ${options.operation}_skipped`, { reason });
    logger.warn(`[${sanitizeForLog(callId)}] e2ee: backend_llm_refused`, { operation: options.operation, reason });
    return { ok: false, reason: 'litellm_credentials_missing' };
  }
  if (isGatewayLlmEnabled()) {
    if (options.replyCanvas) return runCanvasOnGateway(options, options.replyCanvas);
    if (PLAINTEXT_GATEWAY_OPERATIONS.has(options.operation) && options.callId) {
      return runPlaintextOnGateway(options);
    }
    logger.warn(`[${sanitizeForLog(callId)}] ${options.operation}_skipped`, { reason: 'needs_plaintext_reply' });
    return { ok: false, reason: 'litellm_credentials_missing' };
  }
  if (!isDirectLlmConfigured()) {
    logger.warn(`[${sanitizeForLog(callId)}] ${options.operation}_skipped`, { reason: 'litellm_not_configured' });
    return { ok: false, reason: 'litellm_credentials_missing' };
  }
  try {
    const content = await runLlmDirect({
      userPrompt: options.userPrompt,
      ...(options.systemPrompt ? { systemPrompt: options.systemPrompt } : {}),
      model: resolveSummaryModel(options.modelType),
      ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
    });
    await emitFinalDelta(options, content);
    return { ok: true, content };
  } catch (error) {
    if (options.abortSignal?.aborted) return { ok: false, reason: 'cancelled' };
    const message = errorMessage(error);
    logger.warn(`[${sanitizeForLog(callId)}] ${options.operation}_direct_failed`, { engine: 'direct', error: message });
    return { ok: false, reason: 'exception', error: `direct: ${message}` };
  }
}

/**
 * The reply's facts (GATEWAY_ANSWERS[answer]) for an output the backend only decides on (the
 * summary template choice). Through the egress gateway the reply is never opened here: the
 * extractor parses it into bounded values. Direct (no gateway), the same extractor runs here.
 */
export async function executeLlmFacts(options: ExecuteStreamingLlmOptions, answer: GatewayAnswerName): Promise<LlmFactsResult> {
  const callId = options.callId || 'unknown';
  const prompt = {
    userPrompt: options.userPrompt,
    ...(options.systemPrompt ? { systemPrompt: options.systemPrompt } : {}),
    model: resolveSummaryModel(options.modelType),
    ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
  };
  if (options.sealedTranscript && !isGatewayLlmEnabled()) {
    // Never direct to LiteLLM: there is no plaintext transcript here to send.
    logger.warn(`[${sanitizeForLog(callId)}] ${options.operation}_skipped`, { reason: 'sealed_transcript_needs_gateway' });
    return { ok: false, reason: 'litellm_credentials_missing' };
  }
  try {
    if (isGatewayLlmEnabled()) {
      const workspaceId =
        options.sealedTranscript?.workspaceId ??
        (options.callId ? (await repositories.calls.findByExternalId(options.callId))?.workspaceId : undefined);
      if (!workspaceId) {
        logger.warn(`[${sanitizeForLog(callId)}] ${options.operation}_skipped`, { reason: 'no_workspace' });
        return { ok: false, reason: 'litellm_credentials_missing' };
      }
      const facts = await runLlmOnGatewayForFacts(
        {
          ...prompt,
          operation: options.operation,
          callId,
          workspaceId,
          ...(options.sealedTranscript ? { transcript: options.sealedTranscript.transcript } : {}),
        },
        answer,
      );
      return { ok: true, facts };
    }
    if (!isDirectLlmConfigured()) {
      logger.warn(`[${sanitizeForLog(callId)}] ${options.operation}_skipped`, { reason: 'litellm_not_configured' });
      return { ok: false, reason: 'litellm_credentials_missing' };
    }
    const content = await runLlmDirect(prompt);
    const facts = await gatewayAnswerFacts(answer, { status: 200, body: { content }, viaGateway: false }, '');
    return { ok: true, facts: facts.content ?? {} };
  } catch (error) {
    if (options.abortSignal?.aborted) return { ok: false, reason: 'cancelled' };
    const message = errorMessage(error);
    logger.warn(`[${sanitizeForLog(callId)}] ${options.operation}_facts_failed`, { error: message });
    return { ok: false, reason: 'exception', error: message };
  }
}

/**
 * With the transit proxy, the detailed-summary canvas runs on the egress gateway like the
 * summary, but its reply is decrypted here: the canvas, marked items and notifications are built
 * from the text (to move to the extractor, as the template choice did: executeLlmFacts).
 */
const PLAINTEXT_GATEWAY_OPERATIONS = new Set(['detailed_summary_generation']);

async function runPlaintextOnGateway(options: ExecuteStreamingLlmOptions): Promise<StreamingLlmResult> {
  const callId = options.callId || 'unknown';
  try {
    const workspaceId = (await repositories.calls.findByExternalId(callId))?.workspaceId;
    if (!workspaceId) {
      logger.warn(`[${sanitizeForLog(callId)}] ${options.operation}_skipped`, { reason: 'no_workspace' });
      return { ok: false, reason: 'litellm_credentials_missing' };
    }
    const content = await runLlmOnGatewayForPlaintext({
      operation: options.operation,
      callId,
      userPrompt: options.userPrompt,
      ...(options.systemPrompt ? { systemPrompt: options.systemPrompt } : {}),
      model: resolveSummaryModel(options.modelType),
      workspaceId,
      ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
      ...(options.canvasRefs ? { canvasRefs: options.canvasRefs } : {}),
    });
    await emitFinalDelta(options, content);
    return { ok: true, content };
  } catch (error) {
    if (options.abortSignal?.aborted) return { ok: false, reason: 'cancelled' };
    const message = errorMessage(error);
    logger.warn(`[${sanitizeForLog(callId)}] ${options.operation}_gateway_failed`, { engine: 'gateway', error: message });
    return { ok: false, reason: 'exception', error: `gateway: ${message}` };
  }
}

async function runCanvasOnGateway(options: ExecuteStreamingLlmOptions, replyCanvas: SummaryReplyCanvas): Promise<StreamingLlmResult> {
  const callId = options.callId || 'unknown';
  try {
    replyCanvas.sealed = await runLlmOnGatewayForCanvas({
      operation: options.operation,
      callId,
      userPrompt: options.userPrompt,
      ...(options.systemPrompt ? { systemPrompt: options.systemPrompt } : {}),
      model: resolveSummaryModel(options.modelType),
      workspaceId: replyCanvas.workspaceId,
      ...(options.sealedTranscript ? { transcript: options.sealedTranscript.transcript } : {}),
      ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
      ...(options.canvasRefs ? { canvasRefs: options.canvasRefs } : {}),
      // `sealed` is unset until this call succeeds, so only the canvas and its compose inputs go out.
      replyCanvas,
    });
    return { ok: true, content: '' };
  } catch (error) {
    if (options.abortSignal?.aborted) return { ok: false, reason: 'cancelled' };
    const message = errorMessage(error);
    logger.warn(`[${sanitizeForLog(callId)}] ${options.operation}_gateway_failed`, { engine: 'gateway', error: message });
    return { ok: false, reason: 'exception', error: `gateway: ${message}` };
  }
}

async function emitFinalDelta(options: ExecuteStreamingLlmOptions, content: string): Promise<void> {
  if (!options.onDelta) return;
  try {
    await options.onDelta(content);
  } catch (error) {
    logger.warn(`[${sanitizeForLog(options.callId || 'unknown')}] ${options.operation}_on_delta_failed`, {
      error: errorMessage(error),
    });
  }
}

// import { Agent, LLMClient, createUserMessage } from '@framework';
// import { config } from '@/config/env';
// import { extractAgentContent } from '@/utils/agentUtils';
// import { logger } from '@/utils/logger';
// import { repositories } from '@/database/repositories';
// import { orgLLMCredentialService } from '@/services/orgLLMCredentialService';
// import { OrgLLMServiceAccountPurpose } from '@xyne/shared';
// import { runCallAiTask } from '@/services/callAi/callAiGateway';
//
// const MAX_ATTEMPTS = 5;
// const BASE_DELAY_MS = 120_000; // 2 minutes
// const MAX_DELAY_MS = 960_000; // 16 minutes
// const DEFAULT_MODEL = 'glm-latest';
// // Long transcripts producing multi-phase markdown responses can exceed the
// // 120s LLM_REQUEST_TIMEOUT_MS default (and even the previous 300s ceiling for
// // very long recordings), so the streaming client uses a generous per-request
// // timeout rather than the global default. Retries are bounded separately by
// // MAX_ATTEMPTS / backoff above.
// const STREAMING_REQUEST_TIMEOUT_MS = 900_000; // 15 minutes
//
// type ExtractedContent = ReturnType<typeof extractAgentContent>;
//
// export type StreamingLlmFailureReason =
//   | 'cancelled'
//   | 'empty_content'
//   | 'litellm_credentials_missing'
//   | 'exception';
//
// export type StreamingLlmResult =
//   | { ok: true; content: string }
//   | { ok: false; reason: StreamingLlmFailureReason; error?: string };
//
// // Per-user recording-summary model tier. 'fast' (default) uses
// // config.llm.callRecordingFastLitellmModel; 'thinking' uses callRecordingThinkingLitellmModel.
// export type SummaryModelType = 'fast' | 'thinking';
//
// /** Resolve the litellm model name for a summary model tier. */
// export function resolveSummaryModel(modelType: SummaryModelType | undefined): string {
//   return modelType === 'thinking'
//     ? config.llm.callRecordingThinkingLitellmModel || DEFAULT_MODEL
//     : config.llm.callRecordingFastLitellmModel || DEFAULT_MODEL;
// }
//
// export interface ExecuteStreamingLlmOptions {
//   userPrompt: string;
//   systemPrompt?: string;
//   operation: string;
//   callId?: string;
//   /**
//    * Resolve org LLM credentials for this user instead of the call's creator. Needed
//    * when there is no real call behind the request (e.g. a template-selection preview).
//    */
//   userId?: string;
//   abortSignal?: AbortSignal;
//   /**
//    * Which model tier to use for this request: 'fast' (default) or 'thinking'.
//    * Overrides the streaming client's default model per request.
//    */
//   modelType?: SummaryModelType;
//   /**
//    * Invoked as content deltas arrive, with the full text accumulated so far.
//    * Lets a caller render partial output live (e.g. stream into a canvas).
//    * Errors thrown here are swallowed so they never interrupt generation;
//    * throttling is the caller's responsibility.
//    */
//   onDelta?: (accumulatedContent: string) => void | Promise<void>;
// }
//
// interface StreamingLlmCreds {
//   apiKey: string;
//   baseUrl: string;
//   model: string;
// }
//
// // Clients are keyed by the resolved credential tuple so that orgs with their
// // own provisioned LiteLLM keys each get an isolated client (and cache entry),
// // while callers without org provisioning share the env-configured one.
// const streamingLlmClients = new Map<string, LLMClient>();
//
// const sleep = (ms: number): Promise<void> =>
//   new Promise(resolve => setTimeout(resolve, ms));
//
// const getRetryDelayMs = (attempt: number): number =>
//   Math.min(BASE_DELAY_MS * 2 ** (attempt - 1), MAX_DELAY_MS);
//
// const failedResult = (status: string): ExtractedContent =>
//   ({
//     ok: false,
//     reason: 'bad_status',
//     status,
//   }) as ExtractedContent;
//
// const getErrorDetails = (error: unknown) => ({
//   error: error instanceof Error ? error.message : String(error),
//   stack: error instanceof Error ? error.stack : undefined,
// });
//
// async function waitBeforeRetry(
//   callId: string,
//   operation: string,
//   attempt: number,
//   abortSignal?: AbortSignal,
// ): Promise<void> {
//   const delay = getRetryDelayMs(attempt);
//
//   logger.info(`[${callId}] ${operation}_retry_delay`, {
//     attempt,
//     delay_ms: delay,
//   });
//
//   if (!abortSignal) {
//     await sleep(delay);
//     return;
//   }
//
//   if (abortSignal.aborted) {
//     return;
//   }
//
//   // Resolve as soon as the delay elapses OR the request is aborted, whichever
//   // comes first, so a cancelled call doesn't sit through the full backoff (up
//   // to MAX_DELAY_MS) before the loop notices the abort.
//   await new Promise<void>((resolve) => {
//     const onAbort = (): void => {
//       clearTimeout(timer);
//       resolve();
//     };
//     const timer = setTimeout(() => {
//       abortSignal.removeEventListener('abort', onAbort);
//       resolve();
//     }, delay);
//     abortSignal.addEventListener('abort', onAbort, { once: true });
//   });
// }
//
// /** Map a Claw-engine result into the framework agent's extracted-content shape. */
// const clawExtractedAdapter = {
//   ok: (content: string): ExtractedContent => ({ ok: true, content }),
//   fail: (reason: string): ExtractedContent => failedResult(`claw_${reason}`),
// };
//
// /**
//  * Run a non-streaming call LLM task with the legacy retry loop, or on a Claw
//  * agent when CALL_AI_USE_CLAW_AGENT is on (see services/callAi).
//  */
// export async function executeCallLlmWithRetry(
//   createAgent: () => Agent | null | Promise<Agent | null>,
//   buildPrompt: () => string,
//   operation: string,
//   callId: string,
//   buildSystemPrompt?: () => string | undefined,
// ): Promise<ExtractedContent> {
//   const systemPrompt = buildSystemPrompt?.()?.trim();
//   return runCallAiTask(
//     {
//       operation,
//       userPrompt: buildPrompt(),
//       ...(systemPrompt ? { systemPrompt } : {}),
//       ...(callId && callId !== 'unknown' ? { callId } : {}),
//     },
//     clawExtractedAdapter,
//     () => executeCallLlmWithRetryLegacy(createAgent, buildPrompt, operation, callId, buildSystemPrompt),
//   );
// }
//
// /**
//  * Run a call LLM task once (no retry loop), or on a Claw agent when
//  * CALL_AI_USE_CLAW_AGENT is on. For best-effort extras such as labels and tickets.
//  */
// export async function executeCallLlmOnce(
//   createAgent: () => Agent | null | Promise<Agent | null>,
//   prompt: string,
//   operation: string,
//   callId: string | undefined,
// ): Promise<ExtractedContent> {
//   return runCallAiTask(
//     {
//       operation,
//       userPrompt: prompt,
//       ...(callId && callId !== 'unknown' ? { callId } : {}),
//     },
//     clawExtractedAdapter,
//     async () => {
//       const agent = await createAgent();
//       if (!agent) {
//         return failedResult('agent_creation_failed');
//       }
//       const result = await agent.execute({ messages: [createUserMessage(prompt)] });
//       const extracted = extractAgentContent(result);
//       return extracted.ok ? extracted : ({ ...extracted, status: extracted.status ?? result.status } as ExtractedContent);
//     },
//   );
// }
//
// async function executeCallLlmWithRetryLegacy(
//   createAgent: () => Agent | null | Promise<Agent | null>,
//   buildPrompt: () => string,
//   operation: string,
//   callId: string,
//   buildSystemPrompt?: () => string | undefined,
// ): Promise<ExtractedContent> {
//   const logCallId = callId || 'unknown';
//   const totalStart = Date.now();
//
//   for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
//     const attemptStart = Date.now();
//     const isLastAttempt = attempt === MAX_ATTEMPTS;
//
//     logger.info(`[${logCallId}] ${operation}_attempt ${attempt}/${MAX_ATTEMPTS}`);
//
//     try {
//       const agent = await createAgent();
//
//       if (!agent) {
//         logger.error(`[${logCallId}] ${operation}_failed`, {
//           reason: 'agent_creation_failed',
//           attempt,
//         });
//
//         return failedResult('agent_creation_failed');
//       }
//
//       const systemPrompt = buildSystemPrompt?.()?.trim();
//       const result = await agent.execute({
//         messages: [createUserMessage(buildPrompt())],
//         ...(systemPrompt ? { systemPrompt } : {}),
//       });
//
//       const extracted = extractAgentContent(result);
//
//       if (extracted.ok) {
//         logger.info(`[${logCallId}] ${operation}_success`, {
//           attempts_used: attempt,
//           duration_ms: Date.now() - attemptStart,
//           total_duration_ms: Date.now() - totalStart,
//         });
//
//         return extracted;
//       }
//
//       logger.warn(`[${logCallId}] ${operation}_attempt_failed`, {
//         attempt,
//         max_attempts: MAX_ATTEMPTS,
//         reason: extracted.reason,
//         status: extracted.status ?? result.status,
//         duration_ms: Date.now() - attemptStart,
//       });
//
//       if (isLastAttempt) {
//         logger.error(`[${logCallId}] ${operation}_failed_after_retries`, {
//           attempts: MAX_ATTEMPTS,
//           reason: extracted.reason,
//           status: extracted.status ?? result.status,
//           total_duration_ms: Date.now() - totalStart,
//         });
//
//         return extracted;
//       }
//     } catch (error) {
//       logger.warn(`[${logCallId}] ${operation}_attempt_threw`, {
//         attempt,
//         max_attempts: MAX_ATTEMPTS,
//         ...getErrorDetails(error),
//         duration_ms: Date.now() - attemptStart,
//       });
//
//       if (isLastAttempt) {
//         logger.error(`[${logCallId}] ${operation}_failed_after_retries`, {
//           attempts: MAX_ATTEMPTS,
//           ...getErrorDetails(error),
//           total_duration_ms: Date.now() - totalStart,
//         });
//
//         return failedResult('exception');
//       }
//     }
//
//     await waitBeforeRetry(logCallId, operation, attempt);
//   }
//
//   return failedResult('exhausted');
// }
//
// /**
//  * Resolves the LiteLLM credentials for a streaming request. Delegates all
//  * DB / DEFAULT-purpose / env fallback logic to orgLLMCredentialService.
//  * Returns null when no credential is available (service's env fallback
//  * also empty).
//  */
// async function resolveStreamingLlmCreds(
//   callId?: string,
//   requestUserId?: string,
// ): Promise<StreamingLlmCreds | null> {
//   let userId: string | null = requestUserId ?? null;
//
//   if (!userId && callId) {
//     try {
//       userId =
//         (await repositories.calls.findByExternalId(callId))?.createdByUserId ?? null;
//     } catch (error) {
//       logger.warn(`[${callId}] call lookup failed for org credential resolution`, {
//         error: error instanceof Error ? error.message : String(error),
//       });
//     }
//   }
//
//   const credential = await orgLLMCredentialService.getCredentialByUserId(
//     userId,
//     OrgLLMServiceAccountPurpose.CALL_TRANSCRIPT,
//   );
//
//   if (!credential?.apiKey || !credential.baseUrl) {
//     return null;
//   }
//
//   return {
//     apiKey: credential.apiKey,
//     baseUrl: credential.baseUrl,
//     model: credential.defaultModel || config.llm.callLitellmModel || DEFAULT_MODEL,
//   };
// }
//
// /**
//  * Returns a cached LLMClient for the given resolved credentials; callers must
//  * resolve credentials first via resolveStreamingLlmCreds.
//  */
// function getStreamingLlmClient(creds: StreamingLlmCreds): LLMClient {
//   const cacheKey = `${creds.apiKey}\n${creds.baseUrl}\n${creds.model}`;
//
//   let client = streamingLlmClients.get(cacheKey);
//   if (!client) {
//     client = new LLMClient({
//       provider: {
//         type: 'litellm',
//         config: {
//           apiKey: creds.apiKey,
//           baseUrl: creds.baseUrl,
//           timeout: STREAMING_REQUEST_TIMEOUT_MS,
//         },
//       },
//       defaultModel: creds.model,
//       retry: {
//         maxAttempts: MAX_ATTEMPTS,
//         baseDelay: BASE_DELAY_MS,
//         maxDelay: MAX_DELAY_MS,
//         exponentialBackoff: true,
//       },
//     });
//     streamingLlmClients.set(cacheKey, client);
//   }
//
//   return client;
// }
//
// /**
//  * Run a streaming call LLM task through LiteLLM, or on a Claw agent when
//  * CALL_AI_USE_CLAW_AGENT is on (see services/callAi). Claw runs do not stream text
//  * back, so `onDelta` then fires once with the complete content.
//  */
// export async function executeStreamingLlmRequest(
//   options: ExecuteStreamingLlmOptions,
// ): Promise<StreamingLlmResult> {
//   return runCallAiTask<StreamingLlmResult>(
//     {
//       operation: options.operation,
//       userPrompt: options.userPrompt,
//       ...(options.systemPrompt ? { systemPrompt: options.systemPrompt } : {}),
//       ...(options.callId ? { callId: options.callId } : {}),
//       ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
//     },
//     {
//       ok: async (content) => {
//         await emitFinalDelta(options, content);
//         return { ok: true, content };
//       },
//       fail: (reason, error) => ({
//         ok: false,
//         reason: reason === 'cancelled' || reason === 'empty_content' ? reason : 'exception',
//         error: `claw_${reason}${error ? `: ${error}` : ''}`,
//       }),
//     },
//     () => executeStreamingLlmRequestLegacy(options),
//   );
// }
//
// async function emitFinalDelta(options: ExecuteStreamingLlmOptions, content: string): Promise<void> {
//   if (!options.onDelta) return;
//   try {
//     await options.onDelta(content);
//   } catch (error) {
//     logger.warn(`[${options.callId || 'unknown'}] ${options.operation}_on_delta_failed`, {
//       error: error instanceof Error ? error.message : String(error),
//     });
//   }
// }
//
// /**
//  * Requests a streaming completion through the shared framework client,
//  * fully drains the stream, and returns the accumulated final message.
//  * The full drain is required: the framework only resolves `finalMessage`
//  * once the consumer has iterated the stream to completion.
//  */
// async function executeStreamingLlmRequestLegacy(
//   options: ExecuteStreamingLlmOptions,
// ): Promise<StreamingLlmResult> {
//   const callId = options.callId || 'unknown';
//   const totalStart = Date.now();
//
//   if (options.abortSignal?.aborted) {
//     return { ok: false, reason: 'cancelled' };
//   }
//
//   const creds = await resolveStreamingLlmCreds(options.callId, options.userId);
//
//   if (!creds) {
//     logger.warn(`[${callId}] ${options.operation}_skipped`, {
//       reason: 'litellm_credentials_missing',
//     });
//
//     return {
//       ok: false,
//       reason: 'litellm_credentials_missing',
//     };
//   }
//
//   const client = getStreamingLlmClient(creds);
//
//   // The framework's client-level retry is a no-op for streaming: it retries the
//   // synchronous call that constructs the async generator, which always
//   // "succeeds" before any network work happens. The real request runs while the
//   // stream below is drained, so retries have to live here — mirroring
//   // executeCallLlmWithRetry. Only transient exceptions are retried; cancelled,
//   // empty_content, and missing credentials are terminal.
//   for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
//     const attemptStart = Date.now();
//     const isLastAttempt = attempt === MAX_ATTEMPTS;
//     if (options.abortSignal?.aborted) {
//       return { ok: false, reason: 'cancelled' };
//     }
//
//     logger.info(`[${callId}] ${options.operation}_attempt ${attempt}/${MAX_ATTEMPTS}`, {
//       input_length: options.userPrompt.length,
//       has_system_prompt: Boolean(options.systemPrompt),
//     });
//
//     try {
//       const streamResult = await client.generateStream({
//         systemPrompt: options.systemPrompt,
//         messages: [createUserMessage(options.userPrompt)],
//         // Override the cached client's default model per request so 'fast' and
//         // 'thinking' both resolve explicitly (never leak the wrong default).
//         model: resolveSummaryModel(options.modelType),
//         abortSignal: options.abortSignal,
//       });
//
//       try {
//         let accumulated = '';
//         for await (const chunk of streamResult.stream) {
//           if (chunk.type === 'error') {
//             throw new Error(chunk.error || 'LLM stream returned an error chunk');
//           }
//           if (options.onDelta && chunk.type === 'content' && chunk.content) {
//             accumulated += chunk.content;
//             try {
//               await options.onDelta(accumulated);
//             } catch (deltaError) {
//               // A consumer-side render failure must not abort generation.
//               logger.warn(`[${callId}] ${options.operation}_on_delta_failed`, {
//                 error: deltaError instanceof Error ? deltaError.message : String(deltaError),
//               });
//             }
//           }
//         }
//       } catch (error) {
//         // Prevent an unhandled rejection when stream accumulation fails.
//         await streamResult.finalMessage.catch(() => undefined);
//         throw error;
//       }
//
//       const finalMessage = await streamResult.finalMessage;
//       const content = finalMessage.content.trim();
//
//       if (!content) {
//         // Deterministic empty response — retrying only burns the backoff budget.
//         // Logged as an attempt failure; the caller that gives up on the summary
//         // emits the single `<operation>_failed` line for the final failure.
//         logger.warn(`[${callId}] ${options.operation}_attempt_failed`, {
//           attempt,
//           max_attempts: MAX_ATTEMPTS,
//           reason: 'empty_content',
//           duration_ms: Date.now() - attemptStart,
//         });
//
//         return {
//           ok: false,
//           reason: 'empty_content',
//         };
//       }
//
//       logger.info(`[${callId}] ${options.operation}_success`, {
//         attempts_used: attempt,
//         duration_ms: Date.now() - attemptStart,
//         total_duration_ms: Date.now() - totalStart,
//       });
//
//       return {
//         ok: true,
//         content,
//       };
//     } catch (error) {
//       const message = error instanceof Error ? error.message : String(error);
//
//       // Cancellation is terminal; do not consume retries on an aborted request.
//       if (options.abortSignal?.aborted) {
//         return {
//           ok: false,
//           reason: 'cancelled',
//           error: message,
//         };
//       }
//
//       logger.warn(`[${callId}] ${options.operation}_attempt_threw`, {
//         attempt,
//         max_attempts: MAX_ATTEMPTS,
//         ...getErrorDetails(error),
//         duration_ms: Date.now() - attemptStart,
//       });
//
//       if (isLastAttempt) {
//         logger.error(`[${callId}] ${options.operation}_failed_after_retries`, {
//           attempts: MAX_ATTEMPTS,
//           ...getErrorDetails(error),
//           total_duration_ms: Date.now() - totalStart,
//         });
//
//         return {
//           ok: false,
//           reason: 'exception',
//           error: message,
//         };
//       }
//     }
//
//     await waitBeforeRetry(callId, options.operation, attempt, options.abortSignal);
//   }
//
//   // Unreachable: the final attempt always returns above.
//   return { ok: false, reason: 'exception' };
// }
