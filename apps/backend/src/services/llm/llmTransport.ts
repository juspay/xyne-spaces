/**
 * One chat-completions call to an org's LiteLLM, for every AI feature that sends sealed text
 * (message content, ticket descriptions, prompts users wrote). Prompts are SealedText: plain parts
 * and boxes (services/encryption/egress.ts), never joined here.
 *
 * - Egress gateway on: sealed by the encryption service for the `litellm` target (org base URL +
 *   key) and delivered by the egress proxy; the boxes are opened only inside the seal. The answer
 *   comes back encrypted for the lane and is decrypted here, for the caller to parse.
 * - Gateway off: a direct call with the text the boxes hold (nothing is encrypted then).
 */
import type { ExtractorName, GatewayAnswerKind, UnreadableString } from '@xyne/shared';
import { config } from '@/config/env';
import { type SealedChatMessage, chatMessages, isEgressGatewayOn, sendExternal } from '@/services/encryption/egress';
import { openGatewayAnswer } from '@/services/encryption/gatewayAnswer';
import { getEncryptionProvider } from '@/services/encryption/provider';
import { logger } from '@/utils/logger';

export interface LlmCredential {
  baseUrl: string;
  apiKey: string;
}

export interface ChatCompletionRequest {
  credential: LlmCredential;
  model: string;
  messages: readonly SealedChatMessage[];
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

export async function chatCompletion(request: ChatCompletionRequest): Promise<ChatCompletionResult> {
  const viaGateway = isEgressGatewayOn();
  const baseUrl = request.credential.baseUrl.replace(/\/+$/, '');
  const response = await sendExternal({
    operation: request.operation,
    encryptReply: true,
    direct: { url: `${baseUrl}${CHAT_PATH}`, headers: { Authorization: `Bearer ${request.credential.apiKey}` } },
    body: { model: request.model, stream: false, ...request.options, messages: chatMessages(request.messages, viaGateway) },
    ...(request.workspaceId ? { workspaceId: request.workspaceId } : {}),
    timeoutMs: request.timeoutMs ?? config.llm?.requestTimeoutMs,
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
  let content = answer?.choices?.[0]?.message?.content;
  if (viaGateway && typeof content === 'string') {
    // The proxy encrypts the answer for this lane; the caller parses it, so it is opened here.
    ({ content } = await getEncryptionProvider().decryptRequest(
      { content },
      { proxyClient: { role: 'egress', version: config.internal.transitProxyEgressKeyVersion } },
    ));
  }
  if (typeof content !== 'string') {
    throw new Error(`LLM ${request.operation} returned no content`);
  }
  return { content, ...(answer?.usage ? { usage: answer.usage } : {}) };
}

export interface SealedChatCompletionRequest extends ChatCompletionRequest {
  /** The workspace the reply is stored under (its key) and its sealed values belong to. */
  workspaceId: string;
  /** The reply's manifest rule (GATEWAY_ANSWER_KINDS). */
  answer: GatewayAnswerKind;
  /** The facts wanted from the reply's text. */
  derive?: readonly ExtractorName[];
}

export interface SealedChatCompletionResult {
  /** The reply as workspace-key ciphertext: to store, or to compose from. */
  content: UnreadableString;
  /** The facts asked for (`derive`). */
  facts: Record<string, unknown>;
  usage?: ChatCompletionResult['usage'];
}

/**
 * chatCompletion through the egress gateway for a reply the backend does not open: the gateway
 * encrypts it for the lane and the encryption service turns it into workspace-key ciphertext plus
 * the facts asked for (openGatewayAnswer), as call AI does with its reply. Only with the gateway
 * on; callers keep chatCompletion for when it is off.
 */
export async function chatCompletionSealed(request: SealedChatCompletionRequest): Promise<SealedChatCompletionResult> {
  const baseUrl = request.credential.baseUrl.replace(/\/+$/, '');
  const response = await sendExternal({
    operation: request.operation,
    encryptReply: true,
    direct: { url: `${baseUrl}${CHAT_PATH}`, headers: { Authorization: `Bearer ${request.credential.apiKey}` } },
    body: { model: request.model, stream: false, ...request.options, messages: chatMessages(request.messages, true) },
    workspaceId: request.workspaceId,
    timeoutMs: request.timeoutMs ?? config.llm?.requestTimeoutMs,
  });
  if (response.status < 200 || response.status >= 300) {
    // Through the gateway the error body comes back encrypted; only the status is reported.
    logger.warn('[llm] chat completion failed', { operation: request.operation, status: response.status, viaGateway: true });
    throw new Error(`LLM ${request.operation} answered ${response.status}`);
  }
  const answer = response.body as {
    choices?: { message?: { content?: unknown } }[];
    usage?: ChatCompletionResult['usage'];
  } | null;
  const content = answer?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') {
    throw new Error(`LLM ${request.operation} returned no content`);
  }
  const opened = await openGatewayAnswer(
    request.answer,
    { content },
    { content: request.derive ?? [] },
    { workspaceId: request.workspaceId, operation: request.operation },
  );
  const sealed = opened.sealed.content;
  if (!sealed) {
    throw new Error(`LLM ${request.operation} returned no content`);
  }
  return { content: sealed, facts: opened.facts.content ?? {}, ...(answer?.usage ? { usage: answer.usage } : {}) };
}
