/**
 * One chat-completions call to an org's LiteLLM, for every AI feature that sends sealed text
 * (message content, ticket descriptions, prompts users wrote). Prompts are UnreadableText: plain parts
 * and boxes (services/encryption/egress.ts), never joined here.
 *
 * - Egress gateway on: sealed by the encryption service for the `litellm` target (org base URL +
 *   key) and delivered by the egress proxy; the boxes are opened only inside the seal. The answer
 *   comes back encrypted for the lane and is decrypted here, for the caller to parse.
 * - Gateway off: a direct call with the text the boxes hold (nothing is encrypted then).
 */
import { config } from '@/config/env';
import { type ExternalResponse, type UnreadableChatMessage, chatMessages, isEgressGatewayOn, sendExternal } from '@/services/encryption/egress';
import { gatewayAnswerFacts, gatewayAnswerUnreadable } from '@/services/callAi/gatewayLlm';
import type { FieldFacts, GatewayAnswerName, UnreadableString } from '@xyne/spec';
import { logger } from '@/utils/logger';

export interface LlmCredential {
  baseUrl: string;
  apiKey: string;
}

export interface ChatCompletionRequest {
  credential: LlmCredential;
  model: string;
  messages: readonly UnreadableChatMessage[];
  /** The workspace the sealed values belong to (required when a message holds a box). */
  workspaceId?: string;
  /** Other chat-completions fields (temperature, response_format, max_tokens, ...). */
  options?: Record<string, unknown>;
  timeoutMs?: number;
  /** For logs only. */
  operation: string;
}

export interface ChatCompletionResult {
  content: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

const CHAT_PATH = '/chat/completions';

/**
 * The model's reply as it came: encrypted for this lane (every string) through the gateway, plain
 * when it is off. The URL and key come from the backend for now (the caller's org credential);
 * they move to the encryption service later, and then the backend sends neither.
 */
async function requestChat(request: ChatCompletionRequest): Promise<{ response: ExternalResponse; content: unknown; usage?: ChatCompletionResult['usage'] }> {
  const viaGateway = isEgressGatewayOn();
  const baseUrl = request.credential.baseUrl.replace(/\/+$/, '');
  const timeoutMs = request.timeoutMs ?? config.llm?.requestTimeoutMs;
  const response = await sendExternal({
    operation: request.operation,
    direct: { url: `${baseUrl}${CHAT_PATH}`, headers: { Authorization: `Bearer ${request.credential.apiKey}` } },
    // Through the gateway: the AI target every AI call uses (Call AI too), with this org's URL and
    // key for now; they move to the encryption service later, and then the backend sends neither.
    target: {
      type: 'ai-call',
      path: CHAT_PATH,
      baseUrl,
      apiKey: request.credential.apiKey,
      ...(timeoutMs ? { timeoutSecs: Math.min(900, Math.max(1, Math.ceil(timeoutMs / 1000))) } : {}),
    },
    body: { model: request.model, stream: false, ...request.options, messages: chatMessages(request.messages, viaGateway) },
    ...(request.workspaceId ? { workspaceId: request.workspaceId } : {}),
    timeoutMs,
  });
  if (response.status < 200 || response.status >= 300) {
    // Through the gateway the error body comes back encrypted; only the status is reported.
    logger.warn('[llm] chat completion failed', { operation: request.operation, status: response.status, viaGateway });
    throw new Error(`LLM ${request.operation} answered ${response.status}`);
  }
  const answer = response.body as {
    choices?: { message?: { content?: unknown } }[];
    usage?: ChatCompletionResult['usage'];
  } | null;
  // Token counts are numbers: never encrypted.
  return { response, content: answer?.choices?.[0]?.message?.content, ...(answer?.usage ? { usage: answer.usage } : {}) };
}

/**
 * For callers that only decide on the answer: the reply is never opened here. The encryption
 * service parses it with the answer's contract (GATEWAY_ANSWERS[answer]) and returns bounded facts
 * only (numbers, booleans, id-shaped strings); with the gateway off the same extractors run here.
 */
export async function chatCompletionFacts(
  request: ChatCompletionRequest,
  answer: GatewayAnswerName,
): Promise<{ facts: FieldFacts; usage?: ChatCompletionResult['usage'] }> {
  const { response, content, usage } = await requestChat(request);
  if (typeof content !== 'string') {
    throw new Error(`LLM ${request.operation} returned no content`);
  }
  if (response.viaGateway && !request.workspaceId) {
    throw new Error(`LLM ${request.operation}: a gateway answer is read under a workspace's keys (workspaceId)`);
  }
  const facts = await gatewayAnswerFacts(answer, { ...response, body: { content } }, request.workspaceId ?? '');
  return { facts: facts.content ?? {}, ...(usage ? { usage } : {}) };
}

/**
 * For callers that store the answer: the reply as the workspace stores it (a box of workspace-DEK
 * ciphertext; the text as it came with the gateway off), never opened here. Stored values are
 * built from it with compose (e.g. recapSummary).
 */
export async function chatCompletionUnreadable(
  request: ChatCompletionRequest,
  answer: GatewayAnswerName,
): Promise<{ reply: UnreadableString; facts: FieldFacts; usage?: ChatCompletionResult['usage'] }> {
  const { response, content, usage } = await requestChat(request);
  if (typeof content !== 'string') {
    throw new Error(`LLM ${request.operation} returned no content`);
  }
  if (response.viaGateway && !request.workspaceId) {
    throw new Error(`LLM ${request.operation}: a gateway answer is stored under a workspace's keys (workspaceId)`);
  }
  const { facts, sealed } = await gatewayAnswerUnreadable(answer, { ...response, body: { content } }, request.workspaceId ?? '');
  if (!sealed.content) {
    throw new Error(`LLM ${request.operation}: the encryption service returned no sealed reply`);
  }
  return { reply: sealed.content, facts: facts.content ?? {}, ...(usage ? { usage } : {}) };
}

/**
 * The reply as it came. With the egress gateway on, that is the backend lane's ciphertext (GEK):
 * nothing opens it here, so a caller that parses it does not work until it moves to
 * chatCompletionFacts / chatCompletionUnreadable (radar, nudges, email classification, ticket
 * cleaning: out of scope for now). With the gateway off, it is the model's text.
 */
export async function chatCompletion(request: ChatCompletionRequest): Promise<ChatCompletionResult> {
  const { content, usage } = await requestChat(request);
  if (typeof content !== 'string') {
    throw new Error(`LLM ${request.operation} returned no content`);
  }
  return { content, ...(usage ? { usage } : {}) };
}
