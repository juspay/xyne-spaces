/**
 * Ticket Cleaning + Cluster Theme agents: single-turn JSON prompts through chatCompletion.
 *
 * - Cleans ticket descriptions for embeddings and clustering.
 * - Generates cluster themes for Product Insights.
 *
 * A ticket description is sealed: the input JSON holding it is built by a compose (HTML
 * stripped there) and sent as one sealed part.
 */

import { z } from 'zod';
import type { TraceEvent } from '@/agents/llmClient';
import { ticketDescriptionCleanerReplyTemplate, type UnreadableString } from '@xyne/shared';
import { chatCompletion, chatCompletionSealed } from '@/services/llm/llmTransport';
import { composeSafe } from '@/services/encryption/compose';
import { sealedJson, type ShapedSealed } from '@/services/llm/sealedPrompt';

import { config } from '../../config/env.js';
import { orgLLMCredentialService } from '@/services/orgLLMCredentialService';
import { parseAgentOutput } from '../../services/agents/utils.js';
import { logger } from '../../utils/logger.js';
import { getPromptFromLangfuse, PROMPT_NAMES } from '../xyne-ai/langfuse/index.js';
import { OrgLLMServiceAccountPurpose } from '@xyne/shared';

export interface TicketDescriptionCleanerInput {
  title: string;
  /** Plain text, or the sealed description (shaped: HTML stripped inside the compose). */
  description: string | UnreadableString | ShapedSealed;
  description_images?: string[];
}

const TicketDescriptionCleanerOutputSchema = z.object({
  title: z.string().min(1),
  description: z.string().min(1),
});

export type TicketDescriptionCleanerOutput = z.infer<typeof TicketDescriptionCleanerOutputSchema>;

export interface ClusterThemeTicketInput {
  docId: string;
  title: string;
  description?: string;
  clusterId?: string;
}

export type RawClusterInput = Record<string, ClusterThemeTicketInput[]>;

export interface ClusterTheme {
  theme_title: string;
  theme_description: string;
}

export interface MetaThemeGroupInput {
  impacted_clusters: string[];
}

export interface MetaTheme {
  meta_theme: string;
  description: string;
  impacted_clusters: string[];
}

export interface SingleClusterThemeAnalyzerInput {
  cluster_id: string;
  tickets: ClusterThemeTicketInput[];
}

export type SingleClusterThemeAnalyzerOutput = ClusterTheme;

export interface SingleMetaThemeClusterInput {
  cluster_id: string;
  theme_title: string;
  theme_description: string;
}

export interface SingleMetaThemeAnalyzerInput {
  impacted_clusters: string[];
  impacted_cluster_themes: SingleMetaThemeClusterInput[];
}

export interface SingleMetaThemeAnalyzerOutput {
  meta_theme: string;
  description: string;
}

const ClusterThemeSchema = z.object({
  theme_title: z.string(),
  theme_description: z.string(),
});

const MetaThemeSchema = z.object({
  meta_theme: z.string(),
  description: z.string(),
  impacted_clusters: z.array(z.string()),
});

const SingleMetaThemeOutputSchema = z.object({
  meta_theme: z.string(),
  description: z.string(),
});

const DEFAULT_MODEL = config.ticketDescriptionClean?.model || 'glm-latest';
const LANGFUSE_PROMPT_LABEL = 'production';

async function resolvePrompt(
  promptName: string,
  context:
    | 'TicketDescriptionCleaner'
    | 'ClusterThemeAnalyzer'
    | 'SingleClusterThemeAnalyzer'
    | 'SingleMetaThemeAnalyzer',
): Promise<string> {
  const prompt = (await getPromptFromLangfuse(promptName, {
    label: LANGFUSE_PROMPT_LABEL,
  }))?.trim() || null;

  if (prompt) {
    return prompt;
  }

  logger.error(`[${context}] Prompt unavailable from Langfuse and fallback registry`, {
    promptName,
    label: LANGFUSE_PROMPT_LABEL,
  });
  throw new Error(`[${context}] No prompt available for ${promptName}`);
}

async function getTicketDescriptionCleanerPrompt(): Promise<string> {
  return resolvePrompt(PROMPT_NAMES.TICKET_DESCRIPTION_CLEANER, 'TicketDescriptionCleaner');
}

async function getSingleClusterThemeAnalyzerPrompt(): Promise<string> {
  return resolvePrompt(PROMPT_NAMES.CLUSTER_THEME_SINGLE, 'SingleClusterThemeAnalyzer');
}

async function getSingleMetaThemeAnalyzerPrompt(): Promise<string> {
  return resolvePrompt(PROMPT_NAMES.META_THEME_SINGLE, 'SingleMetaThemeAnalyzer');
}

function parseTicketDescriptionCleanerOutput(content: string): TicketDescriptionCleanerOutput {
  const parsed = parseAgentOutput(content, TicketDescriptionCleanerOutputSchema);
  return {
    title: parsed.title.trim(),
    description: parsed.description.trim(),
  };
}

function parseSingleClusterThemeOutput(content: string): SingleClusterThemeAnalyzerOutput {
  const parsed = parseAgentOutput(content, ClusterThemeSchema);
  return {
    theme_title: parsed.theme_title.trim(),
    theme_description: parsed.theme_description.trim(),
  };
}

function parseSingleMetaThemeOutput(content: string): SingleMetaThemeAnalyzerOutput {
  const parsed = parseAgentOutput(content, SingleMetaThemeOutputSchema);
  return {
    meta_theme: parsed.meta_theme.trim(),
    description: parsed.description.trim(),
  };
}

/** The project's org LiteLLM credential (DEFAULT service account). */
async function resolveCredential(projectId: string): Promise<{ baseUrl: string; apiKey: string }> {
  const credential = await orgLLMCredentialService.getCredentialByProjectId(
    projectId,
    OrgLLMServiceAccountPurpose.DEFAULT,
  );

  if (!credential) {
    throw new Error(`No active DEFAULT LiteLLM service account credential for project ${projectId}`);
  }

  return { baseUrl: credential.baseUrl, apiKey: credential.apiKey };
}

/**
 * One single-turn call: the prompt as system, `input` as compact JSON user message (one sealed
 * part when it holds sealed values). Temperature 0, the configured model, as the agents had.
 */
async function runJsonPrompt(
  operation: string,
  prompt: string,
  input: unknown,
  projectId: string,
  workspaceId?: string,
): Promise<string> {
  const [credential, userContent] = await Promise.all([
    resolveCredential(projectId),
    sealedJson(input, { workspaceId: workspaceId ?? '' }),
  ]);
  try {
    const { content } = await chatCompletion({
      credential,
      model: DEFAULT_MODEL,
      messages: [
        { role: 'system', content: prompt },
        { role: 'user', content: userContent },
      ],
      ...(workspaceId ? { workspaceId } : {}),
      options: { temperature: 0 },
      operation,
    });
    logger.info(`[${operation}] LLM output`, { length: content.length, output: content });
    return content;
  } catch (error) {
    logger.error(`[${operation}] LLM run failed`, { error: error instanceof Error ? error.message : error });
    throw error;
  }
}

/**
 * runJsonPrompt through the egress gateway, for a reply the backend does not open: it comes back
 * as workspace-key ciphertext (chatCompletionSealed).
 */
async function runJsonPromptSealed(
  operation: string,
  prompt: string,
  input: unknown,
  projectId: string,
  workspaceId: string,
): Promise<UnreadableString> {
  const [credential, userContent] = await Promise.all([
    resolveCredential(projectId),
    sealedJson(input, { workspaceId }),
  ]);
  try {
    const { content } = await chatCompletionSealed({
      credential,
      model: DEFAULT_MODEL,
      messages: [
        { role: 'system', content: prompt },
        { role: 'user', content: userContent },
      ],
      workspaceId,
      answer: 'ticket-description-clean',
      options: { temperature: 0 },
      operation,
    });
    logger.info(`[${operation}] LLM output`, { sealed: true });
    return content;
  } catch (error) {
    logger.error(`[${operation}] LLM run failed`, { error: error instanceof Error ? error.message : error });
    throw error;
  }
}

export async function cleanTicketDescriptionWithLlm(
  input: TicketDescriptionCleanerInput,
  context: { projectId: string; workspaceId?: string },
): Promise<TicketDescriptionCleanerOutput> {
  const prompt = await getTicketDescriptionCleanerPrompt();
  const promptInput = {
    title: input.title || '',
    description: input.description || '',
    description_images: Array.isArray(input.description_images) ? input.description_images : [],
  };
  let output: string;
  try {
    output = await runJsonPrompt('TicketDescriptionCleaner', prompt, promptInput, context.projectId, context.workspaceId);
  } catch (error) {
    throw new Error(`Ticket description cleaning failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  return parseTicketDescriptionCleanerOutput(output);
}

/**
 * cleanTicketDescriptionWithLlm with the egress gateway on: the answer is not opened here. The
 * encryption service parses and validates it as parseTicketDescriptionCleanerOutput does (compose
 * ticketDescriptionCleanerReply) and returns the cleaned description encrypted under the
 * workspace's key. Throws as cleanTicketDescriptionWithLlm does when the call or the answer fails.
 */
export async function cleanTicketDescriptionWithLlmSealed(
  input: TicketDescriptionCleanerInput,
  context: { projectId: string; workspaceId: string },
): Promise<{ description: UnreadableString }> {
  const prompt = await getTicketDescriptionCleanerPrompt();
  const promptInput = {
    title: input.title || '',
    description: input.description || '',
    description_images: Array.isArray(input.description_images) ? input.description_images : [],
  };
  let reply: UnreadableString;
  try {
    reply = await runJsonPromptSealed('TicketDescriptionCleaner', prompt, promptInput, context.projectId, context.workspaceId);
  } catch (error) {
    throw new Error(`Ticket description cleaning failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const cleaned = await composeSafe(
    { template: ticketDescriptionCleanerReplyTemplate, inputs: { reply } },
    { workspaceId: context.workspaceId },
  );
  if (cleaned.unchanged) {
    throw new Error('Ticket description cleaning returned no description');
  }
  return { description: cleaned.value };
}

export async function generateSingleClusterThemeWithLlm(
  input: SingleClusterThemeAnalyzerInput,
  projectId: string,
): Promise<SingleClusterThemeAnalyzerOutput> {
  if (!input?.cluster_id?.trim()) {
    throw new Error('Cluster theme generation failed: missing cluster_id');
  }

  if (!Array.isArray(input.tickets) || input.tickets.length === 0) {
    throw new Error(`Cluster theme generation failed: no tickets for cluster ${input.cluster_id}`);
  }

  const prompt = await getSingleClusterThemeAnalyzerPrompt();
  let output: string;
  try {
    output = await runJsonPrompt('SingleClusterThemeAnalyzer', prompt, input, projectId);
  } catch (error) {
    throw new Error(`Single cluster theme analysis failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  return parseSingleClusterThemeOutput(output);
}

export async function generateSingleMetaThemeWithLlm(
  input: SingleMetaThemeAnalyzerInput,
  projectId: string,
): Promise<SingleMetaThemeAnalyzerOutput> {
  if (!Array.isArray(input?.impacted_clusters) || input.impacted_clusters.length === 0) {
    throw new Error('Meta theme generation failed: impacted_clusters is empty');
  }

  if (!Array.isArray(input.impacted_cluster_themes) || input.impacted_cluster_themes.length === 0) {
    throw new Error('Meta theme generation failed: impacted_cluster_themes is empty');
  }

  const prompt = await getSingleMetaThemeAnalyzerPrompt();
  let output: string;
  try {
    output = await runJsonPrompt('SingleMetaThemeAnalyzer', prompt, input, projectId);
  } catch (error) {
    throw new Error(`Single meta theme analysis failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  return parseSingleMetaThemeOutput(output);
}

export { MetaThemeSchema, TicketDescriptionCleanerOutputSchema, type TraceEvent };
