import { z } from 'zod';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import {
  OrgLLMServiceAccountPurpose,
  MessageType,
  SurfaceAreaType,
  ChannelScopeType,
} from '@xyne/shared';
import { UnreadableString, derive } from '@xyne/spec';
import { readFacts, readRowFacts } from '@/database/readFacts';
import { parseAgentOutput } from '@/services/agents/utils';
import { extractPlainTextFromHtml } from '@/utils/contentUtils';
import type { UnreadableChatMessage } from '@/services/encryption/egress';
import { chatCompletion } from '@/services/llm/llmTransport';
import { unreadableJson, shaped, type ShapedUnreadable } from '@/services/llm/unreadablePrompt';
import { extractUrls } from '@/utils/urlUtils';
import { ENTITY_URL_PATTERNS, HASH_ENTITY_PATTERNS } from '../entityUrlPatterns';
import type {
  MessageNudgePayload,
  MessageNudgeEvaluationContext,
  ActivityContextOutput,
  NudgeBuildContextRuntime,
} from '../types';
import { orgLLMCredentialService } from '@/services/orgLLMCredentialService';

const DEFAULT_MAX_PROJECT_TAGS = 40;
const THREAD_MESSAGE_LIMIT = 15;

export function normalizeText(content: string, hasAttachment: boolean): string {
  const text = extractPlainTextFromHtml(content).trim();
  if (!text && hasAttachment) return 'Sent an attachment';
  return text;
}

/**
 * A message's text for a nudge prompt: its sealed content with the HTML stripped (inside the
 * compose, never here), or the plain text it already is.
 */
export function nudgeText(content: string | UnreadableString): string | ShapedUnreadable {
  return content instanceof UnreadableString ? shaped(content, { steps: ['stripHtml'] }) : content;
}

/**
 * The message a nudge is about, re-read by id: the activity event no longer carries its text.
 * `text` is the sealed content for the prompt (HTML stripped in the compose), or 'Sent an
 * attachment' when it has no visible text, as the engine's messageText did.
 */
export async function readNudgeMessageText(
  messageId: string,
): Promise<{ text: string | ShapedUnreadable; workspaceId: string | null }> {
  const message = await db.message.findUnique({
    where: { messageId },
    select: { content: true, workspaceId: true },
  });
  if (!message) return { text: 'Sent an attachment', workspaceId: null };
  const facts = await readRowFacts('Message', message, { content: { textLength: derive.textLength } }, message.workspaceId);
  return {
    text: facts.content?.textLength ? nudgeText(message.content) : 'Sent an attachment',
    workspaceId: message.workspaceId,
  };
}

export async function fetchExistingProjectTags(
  projectId: string,
  limit: number = DEFAULT_MAX_PROJECT_TAGS,
): Promise<string[]> {
  const tickets = await db.ticket.findMany({
    where: { projectId },
    select: { id: true },
  });

  if (tickets.length === 0) return [];

  const groups = await db.ticketTag.groupBy({
    by: ['name'],
    where: {
      ticketId: { in: tickets.map((t) => t.id) },
      name: { not: '' },
    },
    _count: { name: true },
    orderBy: [{ _count: { name: 'desc' } }, { name: 'asc' }],
    take: limit,
  });

  return groups
    .map((g) => g.name.trim())
    .filter((name) => name.length > 0);
}

/**
 * Checks whether a message is eligible for nudge evaluation.
 * Used as a lookback handler gate for message-triggered definitions.
 *
 * Accepts either a full MessageNudgePayload-like object or raw IDs
 * extracted from an activity event's contextMetadata.
 */
export async function isEligibleMessage(params: {
  messageId: string;
  channelId: string;
  conversationId: string;
}): Promise<boolean> {
  const { messageId, channelId, conversationId } = params;

  const channel = await db.channel.findUnique({
    where: { id: channelId },
    select: { scopeType: true },
  });

  if (!channel) return false;
  if (channel.scopeType === ChannelScopeType.DM || channel.scopeType === ChannelScopeType.GROUP_DM) return false;

  const conversation = await db.conversation.findUnique({
    where: { conversationId },
    select: { initialMessageId: true },
  });

  if (!conversation || conversation.initialMessageId !== messageId) return false;

  const message = await db.message.findUnique({
    where: { messageId },
    select: { msgType: true, content: true, hasAttachment: true, workspaceId: true },
  });

  if (!message) return false;
  if (message.msgType === MessageType.SYSTEM || message.msgType === MessageType.BOT) return false;

  // The content is sealed: whether it has visible text comes as a fact.
  const facts = await readRowFacts('Message', message, { content: { textLength: derive.textLength } }, message.workspaceId);
  if (!facts.content?.textLength && !message.hasAttachment) return false;

  return true;
}

/**
 * Shared buildContext implementation for all message-triggered nudge definitions.
 * Fetches recent thread messages and project tags, then assembles the evaluation context.
 */
export async function buildMessageNudgeContext(
  payload: MessageNudgePayload,
  activityContext: ActivityContextOutput,
  runtime: NudgeBuildContextRuntime,
): Promise<MessageNudgeEvaluationContext> {
  const [recentMessages, existingProjectTags] = await Promise.all([
    db.message.findMany({
      where: {
        conversationId: payload.conversationId,
        isDeleted: false,
        msgType: { in: [MessageType.USER, MessageType.BOT] },
        messageId: { not: payload.messageId },
      },
      orderBy: { createdAt: 'desc' },
      take: THREAD_MESSAGE_LIMIT,
      select: {
        messageId: true,
        content: true,
        senderId: true,
        createdAt: true,
        hasAttachment: true,
        workspaceId: true,
      },
    }),
    fetchExistingProjectTags(payload.projectId),
  ]);

  // The content is sealed: it is carried as it is (for an LLM prompt built as UnreadableText), and an
  // attachment-only message (no visible text, a fact) reads as before.
  const ordered = recentMessages.slice().reverse();
  const facts = ordered.length
    ? await readFacts('Message', ordered, { content: { textLength: derive.textLength } }, ordered[0].workspaceId)
    : [];
  const threadMessages = ordered.map((msg, index) => ({
    messageId: msg.messageId,
    content: !facts[index]?.content?.textLength && msg.hasAttachment ? 'Sent an attachment' : msg.content,
    senderId: msg.senderId,
    createdAt: msg.createdAt,
  }));

  return {
    triggerEvent: runtime.event,
    enrichedActivity: runtime.enrichedActivity,
    source: {
      sourceId: runtime.messagePayload?.messageId ?? payload.messageId,
      projectId: payload.projectId,
      sourceType: SurfaceAreaType.MESSAGE,
    },
    threadMessages,
    projectTags: existingProjectTags,
    activityContext,
    message: payload,
  };
}

// --- LLM agent runner with retry-on-malformed-JSON ---

const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_MODEL = 'glm-flash-experimental';

export interface RunNudgeAgentOptions {
  /** Display name for the agent (used in logs). */
  agentName: string;
  /** System prompt for the agent. */
  systemPrompt: string;
  /**
   * User input payload, sent as pretty JSON. It may hold sealed values (or `nudgeText` ones):
   * the JSON is then built by a compose template and sent as one sealed part.
   */
  input: Record<string, unknown>;
  /** The workspace whose keys the input's sealed values are under (required when it holds one). */
  workspaceId?: string | null;
  /** Zod schema to validate the LLM output. */
  schema: z.ZodSchema;
  /** Model override (default: glm-flash-experimental). */
  model?: string;
  /** Max retry attempts after the initial call (default: 2). */
  maxRetries?: number;
  /** Temperature for generation (default: 0.1). */
  temperature?: number;
  /** Project whose organization owns the LiteLLM service-account credential. */
  projectId: string;
}

/**
 * Runs a single-turn JSON agent through chatCompletion, retrying on malformed JSON output.
 *
 * On parse failure the malformed assistant response is appended to the conversation and a
 * correction prompt is sent, giving the LLM a chance to fix its output without losing context.
 */
export async function runNudgeAgent<T>(opts: RunNudgeAgentOptions): Promise<T> {
  const {
    agentName,
    systemPrompt,
    input,
    workspaceId,
    schema,
    model = DEFAULT_MODEL,
    maxRetries = DEFAULT_MAX_RETRIES,
    temperature = 0.1,
    projectId,
  } = opts;

  const credential = await orgLLMCredentialService.getCredentialByProjectId(
    projectId,
    OrgLLMServiceAccountPurpose.DEFAULT,
  );
  if (!credential) {
    throw new Error('LiteLLM credentials are not configured for this organization');
  }

  const userInput = await unreadableJson(input, { workspaceId: workspaceId ?? '', indent: 2 });
  const messages: UnreadableChatMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userInput },
  ];

  let lastError: Error | undefined;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let rawOutput: string;
    try {
      ({ content: rawOutput } = await chatCompletion({
        credential: { baseUrl: credential.baseUrl, apiKey: credential.apiKey },
        model,
        messages,
        ...(workspaceId ? { workspaceId } : {}),
        options: { temperature },
        operation: agentName,
      }));
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      logger.warn(`[${agentName}] Run failed`, {
        attempt: attempt + 1,
        maxRetries,
        error: lastError.message,
      });
      continue;
    }

    try {
      return parseAgentOutput(rawOutput, schema) as T;
    } catch (parseError) {
      lastError = parseError instanceof Error ? parseError : new Error(String(parseError));

      logger.warn(`[${agentName}] Parse failed, retrying with correction`, {
        attempt: attempt + 1,
        maxRetries,
        error: lastError.message,
      });

      if (attempt < maxRetries) {
        messages.push({ role: 'assistant', content: rawOutput });
        messages.push({
          role: 'user',
          content: `Your previous response was not valid JSON. Error: ${lastError.message}. Please respond with ONLY a valid JSON object matching the required schema. No markdown, no commentary, no code fences.`,
        });
      }
    }
  }

  throw lastError ?? new Error(`${agentName} failed after retries.`);
}

// --- Channel ID resolution ---

/**
 * Resolves the channelId for a message by looking up its conversation.
 * Returns empty string if resolution fails.
 */
export async function resolveChannelIdForMessage(messageId: string): Promise<string> {
  try {
    const msg = await db.message.findUnique({
      where: { messageId },
      select: { conversation: { select: { channelId: true } } },
    });
    return msg?.conversation?.channelId ?? '';
  } catch {
    logger.warn('[resolveChannelIdForMessage] Failed to resolve channelId', { messageId });
    return '';
  }
}

// --- URL parsing helpers for implicit nudge definitions ---

export interface ParsedEntityReference {
  targetType: SurfaceAreaType;
  targetId: string;
}

/**
 * Extracts all Xyne entity references from URLs found in HTML content.
 *
 * URL extraction: reuses extractUrls() from @/utils/urlUtils (HTML-aware,
 * handles bare domains, TLD validation, deduplication).
 *
 * Entity matching: uses the shared ENTITY_URL_PATTERNS (path-segment matching)
 * and HASH_ENTITY_PATTERNS (hash-fragment matching) from entityUrlPatterns.ts
 * — the same patterns used by activityContextResolver.
 *
 * Returns deduplicated list of (targetType, targetId) pairs.
 */
export function parseXyneUrlsFromContent(htmlContent: string): ParsedEntityReference[] {
  const urls = extractUrls(htmlContent);
  if (urls.length === 0) return [];

  const results: ParsedEntityReference[] = [];
  const seen = new Set<string>();

  for (const rawUrl of urls) {
    let pathname: string;
    let hash: string;
    try {
      // extractUrls may return bare domains; prepend protocol for URL parsing
      const normalized = rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`;
      const url = new URL(normalized);
      pathname = url.pathname;
      hash = url.hash;
    } catch {
      continue;
    }

    // Match path-segment patterns (ticket, canvas, etc.)
    for (const { pattern, surfaceType, idGroup } of ENTITY_URL_PATTERNS) {
      const match = pathname.match(pattern);
      if (!match?.[idGroup]) continue;

      // Only create links for entity types that are valid SurfaceAreaType targets
      if (surfaceType !== 'TICKET' && surfaceType !== 'CANVAS' && surfaceType !== 'MESSAGE') continue;

      const targetId = match[idGroup];
      const key = `${surfaceType}:${targetId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({ targetType: surfaceType as SurfaceAreaType, targetId });
    }

    // Match hash-fragment patterns (e.g. #messageId=...)
    if (hash) {
      for (const { pattern, surfaceType, idGroup } of HASH_ENTITY_PATTERNS) {
        if (surfaceType !== 'TICKET' && surfaceType !== 'CANVAS' && surfaceType !== 'MESSAGE') continue;

        const match = hash.match(pattern);
        if (!match?.[idGroup]) continue;

        const targetId = match[idGroup];
        const key = `${surfaceType}:${targetId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        results.push({ targetType: surfaceType as SurfaceAreaType, targetId });
      }
    }
  }

  return results;
}
