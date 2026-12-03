/**
 * Thread Summarizer: summarizes thread / channel / email messages in Xyne Spaces.
 *
 * Message bodies are sealed: the user message is built by the area1SummaryPrompt compose
 * template (HTML stripped next to the plaintext) and goes out as one sealed part through
 * chatCompletion. A user's custom focus (a sealed recap prompt) is a SealedText part of the system
 * prompt. chatCompletion does not stream: the stream yields the whole answer once.
 */

import { z } from 'zod';

import type { Attachment, Message, TraceEvent } from '@/agents/llmClient';
import { UnreadableString, area1SummaryPromptTemplate } from '@xyne/shared';

// Import langfuse for prompt management
import { getPromptFromLangfuse, PROMPT_NAMES } from '../xyne-ai/langfuse/index.js';

import { logger } from '../../utils/logger.js';
import { orgLLMCredentialService } from '@/services/orgLLMCredentialService';
import { OrgLLMServiceAccountPurpose } from '@xyne/shared';
import { composeSafe } from '@/services/encryption/compose';
import { sealedText, type SealedText } from '@/services/encryption/egress';
import { chatCompletion } from '@/services/llm/llmTransport';

// Import and re-export shared types from helpers
import type { EnhancedEntityMetadata } from '../xyne-ai/tools/helpers.js';
export type { EnhancedEntityMetadata };

/**
 * Context for the summarizer agent
 */
export interface SummarizerContext {
  readonly userId: string;
  readonly conversationId: string;
  readonly channelId: string;
  readonly summarizationType?: 'thread' | 'channel' | 'searchMessage' | 'recap' | 'emailThread';
  readonly searchQuery?: string; // Added for search message context
  readonly modelName?: string; // CAC-resolved model override
  /** Optional user-defined focus area appended to the base prompt (a sealed recap prompt). */
  readonly customPrompt?: string | UnreadableString;
  /** The workspace the sealed message bodies belong to (their keys). */
  readonly workspaceId: string;
}

/**
 * Input for summarizing a thread
 */
export interface ThreadSummaryInput {
  readonly messages: readonly ThreadMessage[];
  readonly maxLength?: number;
  readonly messageIdMapping?: Map<number, string>;  // 1-based index to messageId mapping for citations (legacy)
  readonly conversationIdMapping?: Map<number, string>;  // 1-based index to conversationId mapping (for channel summary, legacy)
  readonly entityMapping?: Map<number, EnhancedEntityMetadata>;  // NEW: Enhanced entity mapping for multi-entity support
  /**
   * File attachments for the LLM (same approach as Ask AI). Not sent for now: chatCompletion
   * carries text parts only.
   */
  readonly jafAttachments?: readonly Attachment[];
}

/**
 * Thread message structure
 */
export interface ThreadMessage {
  readonly id: string;
  /** A message's sealed content, or plain text (an email built from unsealed fields). */
  readonly content: string | UnreadableString;
  readonly authorName: string;
  readonly createdAt: Date;
  readonly hasAttachment?: boolean;
}

/**
 * Citation reference linking a key point to a source message
 * Enhanced to support multiple entity types (recap-specific)
 */
export interface Citation {
  readonly messageIndex: number;  // 1-based index from the input messages
  readonly messageId: string;     // The actual message ID for linking (legacy)
  readonly conversationId?: string;  // Conversation ID for navigation
  readonly channelId?: string;    // Channel ID for navigation

  // NEW: Multi-entity support
  readonly entityType?: 'message' | 'attachment' | 'call' | 'recording' | 'canvas' | 'ticket' | 'web_search' | 'email' | 'knowledge_base';
  readonly entityId?: string;
  readonly canvasId?: string;
  readonly callId?: string;
  readonly ticketId?: string;
  readonly isTicket?: boolean;
  readonly externalUrl?: string;
  readonly isExternal?: boolean;
}

/**
 * Key point with citation
 */
export interface KeyPointWithCitation {
  readonly point: string;
  readonly citation: Citation;
}

/**
 * Simplified agent output (same for both thread and channel)
 */
export interface AgentRawOutput {
  readonly summary: string;
  readonly keypoints: string;  // Newline-separated bullet points
  readonly citations: Record<number, number>;  // {pointNumber: messageNumber} - maps keypoint index to source message [N]
}

/**
 * Unified structured output for summarization - includes deterministic counts
 * Same format for both thread and channel summaries
 */
export interface SummaryOutput {
  readonly summary: string;
  readonly keyPoints: KeyPointWithCitation[];
  readonly participantCount: number;  // Calculated deterministically
  readonly messageCount: number;      // Calculated deterministically
}

/**
 * Streaming chunk for real-time updates
 */
export interface StreamChunk {
  type: 'delta' | 'complete' | 'error' | 'tool_start' | 'tool_end';
  content?: string;
  output?: SummaryOutput;
  error?: string;
  toolName?: string;
  toolResult?: string;
}

// ============================================================================
// Output Schema
// ============================================================================

/**
 * Zod schema for structured output validation
 */
const ThreadSummaryOutputSchema = z.object({
  summary: z.string().describe('A concise summary of the thread conversation'),
  keyPoints: z.array(z.string()).describe('Key discussion points from the thread'),
  participantCount: z.number().describe('Number of unique participants in the thread'),
  messageCount: z.number().describe('Total number of messages in the thread'),
  topicsTouched: z.array(z.string()).describe('Main topics discussed in the thread'),
});

// ============================================================================
// Agent Definition
// ============================================================================

const LANGFUSE_PROMPT_LABEL = 'production';

/**
 * Mapping of summarization types to their corresponding Langfuse prompt names
 * Add new types here to extend support
 */
const SUMMARIZATION_TYPE_TO_PROMPT: Record<string, string> = {
  channel: PROMPT_NAMES.FETCH_CHANNEL_MESSAGES,
  thread: PROMPT_NAMES.FETCH_THREAD_MESSAGES,
  recap: PROMPT_NAMES.FETCH_CHANNEL_MESSAGES_RECAP,
  searchMessage: PROMPT_NAMES.SUMMARIZE_SEARCH_MESSAGES,
  emailThread: PROMPT_NAMES.SUMMARIZE_EMAIL_THREAD,
};

/**
 * Resolve the summarizer prompt from Langfuse based on summarization type.
 * If a customPrompt is provided, it is appended to the base prompt to guide
 * the AI towards the user's specific interests.
 */
async function resolveSummarizerPrompt(
  summarizationType: SummarizerContext['summarizationType'],
  customPrompt?: string | UnreadableString
): Promise<SealedText> {
  const promptName = summarizationType && SUMMARIZATION_TYPE_TO_PROMPT[summarizationType]
    ? SUMMARIZATION_TYPE_TO_PROMPT[summarizationType]
    : PROMPT_NAMES.FETCH_THREAD_MESSAGES;

  const prompt = await getPromptFromLangfuse(promptName, {
    label: LANGFUSE_PROMPT_LABEL,
  });

  if (!prompt) {
    throw new Error(`Failed to get prompt from Langfuse: ${promptName}`);
  }

  // A sealed custom prompt is a part of its own (its callers only pass one that is set).
  if (customPrompt instanceof UnreadableString) {
    return sealedText`${prompt}\n\nAdditional focus area requested by the user: ${customPrompt}`;
  }
  if (customPrompt && customPrompt.trim()) {
    return [`${prompt}\n\nAdditional focus area requested by the user: ${customPrompt.trim()}`];
  }

  return [prompt];
}

/** The summarizer's sampling temperature, as the agent had it. */
const SUMMARIZER_TEMPERATURE = 0.3;

/**
 * Parse simplified agent output (summary, keypoints, citations)
 * Converts to structured format with deterministic counts
 */
function parseAgentOutput(
  content: string,
  messageIdMapping?: Map<number, string>,
  messageCount: number = 0,
  participantCount: number = 0,
  entityMapping?: Map<number, EnhancedEntityMetadata>  // NEW: Enhanced entity mapping
): SummaryOutput {
  // Remove <think>...</think> blocks (used by some reasoning models)
  let jsonContent = content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  
  // Try to find JSON object in the content
  const jsonMatch = jsonContent.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    jsonContent = jsonMatch[0];
  }
  
  try {
    const parsed = JSON.parse(jsonContent) as AgentRawOutput;

    let keyPoints: KeyPointWithCitation[] = [];

    // Support both formats:
    //  - "points": [...] array  (recap prompt format)
    //  - "keypoints": "..."     newline-separated string (legacy format)
    const rawPointsArray: string[] = (() => {
      const anyParsed = parsed as any;
      if (Array.isArray(anyParsed.points) && anyParsed.points.length > 0) {
        return anyParsed.points as string[];
      }
      if (anyParsed.keypoints && typeof anyParsed.keypoints === 'string') {
        return anyParsed.keypoints
          .split('\n')
          .map((p: string) => p.trim())
          .filter((p: string) => p.length > 0);
      }
      return [];
    })();

    if (rawPointsArray.length > 0) {
      const citations = (parsed as any).citations || {};

      keyPoints = rawPointsArray.map((rawPoint: string, index: number) => {
        // Strip leading bullet characters (•, -, *)
        const point = rawPoint.replace(/^[•\-*]\s*/, '').trim();

        const pointNum = index + 1;
        const rawCitation = citations[pointNum] ?? citations[String(pointNum)];
        const citationMsgIndex = typeof rawCitation === 'number' ? rawCitation : (typeof rawCitation === 'string' ? parseInt(rawCitation, 10) : 1);

        if (entityMapping && entityMapping.has(citationMsgIndex)) {
          const entity = entityMapping.get(citationMsgIndex)!;
          return {
            point,
            citation: {
              messageIndex: citationMsgIndex,
              messageId: entity.messageId || '',
              conversationId: entity.conversationId,
              channelId: entity.channelId,
              entityType: entity.entityType,
              entityId: entity.entityId,
              canvasId: entity.canvasId,
              callId: entity.callId,
              ticketId: entity.ticketId,
              isTicket: entity.entityType === 'ticket',
            },
          };
        }

        return {
          point,
          citation: {
            messageIndex: citationMsgIndex,
            messageId: messageIdMapping?.get(citationMsgIndex) || '',
          },
        };
      });
    }

    return {
      summary: parsed.summary || '',
      keyPoints,
      participantCount,
      messageCount,
    };
  } catch (error) {
    throw new Error(`Failed to parse agent output: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }
}

// ============================================================================
// Model call
// ============================================================================

/** The org's LiteLLM credential for the user (DEFAULT service account). */
async function resolveCredential(context: SummarizerContext): Promise<{ baseUrl: string; apiKey: string }> {
  const credential = await orgLLMCredentialService.getCredentialByUserId(
    context.userId,
    OrgLLMServiceAccountPurpose.DEFAULT,
  );

  if (!credential) {
    throw new Error(`No active DEFAULT LiteLLM service account credential for user ${context.userId}`);
  }

  return { baseUrl: credential.baseUrl, apiKey: credential.apiKey };
}

/**
 * The user message: the formatted messages, built next to the plaintext by the
 * area1SummaryPrompt template, as one sealed value.
 */
async function buildUserMessage(
  messages: readonly ThreadMessage[],
  context: SummarizerContext,
  summarizationType: NonNullable<SummarizerContext['summarizationType']>,
  searchQuery?: string,
): Promise<UnreadableString> {
  const result = await composeSafe(
    {
      template: area1SummaryPromptTemplate,
      inputs: {
        summarizationType,
        ...(searchQuery !== undefined ? { searchQuery } : {}),
        messages: messages.map((msg) => ({
          authorName: msg.authorName,
          createdAtMs: msg.createdAt.getTime(),
          ...(msg.hasAttachment !== undefined ? { hasAttachment: msg.hasAttachment } : {}),
          ...(msg.content instanceof UnreadableString ? { content: msg.content } : { plainContent: msg.content }),
        })),
      },
    },
    { workspaceId: context.workspaceId },
  );
  if (result.unchanged) throw new Error('Summary prompt compose returned unchanged');
  return result.value;
}

/** One chat completion with the summarizer's prompt; the model's raw answer. */
async function callSummarizer(
  input: ThreadSummaryInput,
  context: SummarizerContext,
  summarizationType: NonNullable<SummarizerContext['summarizationType']>,
  searchQuery?: string,
): Promise<string> {
  const credential = await resolveCredential(context);
  logger.info(`[Summariser] Calling "${context.modelName}" with "ORG_LITELLM_SERVICE_ACCOUNT"`);
  if (input.jafAttachments?.length) {
    logger.warn('[Summariser] Attachments are not sent: the LLM transport carries text only', {
      attachments: input.jafAttachments.length,
    });
  }
  const [systemPrompt, userMessage] = await Promise.all([
    resolveSummarizerPrompt(context.summarizationType, context.customPrompt),
    buildUserMessage(input.messages, context, summarizationType, searchQuery),
  ]);
  const { content } = await chatCompletion({
    credential,
    model: context.modelName ?? '',
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userMessage },
    ],
    workspaceId: context.workspaceId,
    options: { temperature: SUMMARIZER_TEMPERATURE },
    operation: 'summariser',
  });
  const truncated = content.length > 1000 ? `${content.slice(0, 1000)}… [truncated]` : content;
  logger.info(`[Summariser] Success: ${truncated}`);
  return content;
}

/**
 * Calculate deterministic counts from messages
 */
function calculateCounts(messages: readonly ThreadMessage[]): { messageCount: number; participantCount: number } {
  const uniqueAuthors = new Set(messages.map(m => m.authorName));
  return {
    messageCount: messages.length,
    participantCount: uniqueAuthors.size,
  };
}

// ============================================================================
// Streaming Execution Function
// ============================================================================

/**
 * Unified summarize stream for thread and channel summarization. The model's answer comes in
 * one piece (chatCompletion does not stream): one delta, then the parsed output.
 *
 * @param input - The messages and options
 * @param context - The execution context (must include summarizationType)
 * @yields StreamChunk - The answer, then the parsed output (or an error)
 */
export async function* summarizeStream(
  input: ThreadSummaryInput,
  context: SummarizerContext
): AsyncGenerator<StreamChunk, void, unknown> {
  const isSearchMessage = context.summarizationType === 'searchMessage';
  const idMapping = isSearchMessage ? undefined : input.messageIdMapping;
  const entityMapping = isSearchMessage ? undefined : input.entityMapping;

  // Calculate deterministic counts from input messages
  const { messageCount, participantCount } = calculateCounts(input.messages);

  try {
    const content = await callSummarizer(input, context, context.summarizationType || 'thread', context.searchQuery);
    yield { type: 'delta', content };
    yield {
      type: 'complete',
      output: parseAgentOutput(content, idMapping, messageCount, participantCount, entityMapping),
    };
  } catch (error) {
    logger.error(`[Summariser] Error: ${error instanceof Error ? error.message : 'Unknown error'}`);
    yield {
      type: 'error',
      error: error instanceof Error ? error.message : 'Unknown error occurred',
    };
  }
}

// ============================================================================
// Non-Streaming Execution Function
// ============================================================================

/**
 * Summarize a thread of messages (non-streaming)
 *
 * @param input - The thread messages and options
 * @param context - The execution context
 * @returns The thread summary
 */
export async function summarizeThread(
  input: ThreadSummaryInput,
  context: SummarizerContext,
): Promise<SummaryOutput> {
  const { messageCount, participantCount } = calculateCounts(input.messages);
  // The prompt is chosen by the context's type; the messages are formatted as a thread.
  const content = await callSummarizer(input, context, 'thread');
  return parseAgentOutput(content, input.messageIdMapping, messageCount, participantCount, input.entityMapping);
}

// ============================================================================
// Exports
// ============================================================================

export {
  ThreadSummaryOutputSchema,
  calculateCounts,
  type Message,
  type TraceEvent,
};
