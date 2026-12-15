import { logger } from '@/utils/logger';
import { AgentsConfig } from '@/agents/config';
import { isPrivateDecisionEngineConfigured } from '@/services/decision/targets';
import { generateLlmTags } from './generators/llm';
import { buildQuestions, generateJevTags, runShadowTagGeneration } from './generators/xorShadow';
import { DESK_EMAIL_SOURCE_TYPE } from './deskEmail';
import type { UnreadableString } from '@xyne/spec';
import type { CategoryConfig, GeneratedTag, GeneratorFn } from './types';

export type TagEngine = 'llm' | 'jev';

export interface GenerateTagsInput {
  /** The thread as the context builder made it: sealed for desk email. */
  context: string | UnreadableString;
  categories: Record<string, CategoryConfig>;
  sourceType: string;
  workspaceId: string;
  /** For logs and the shadow comparison. */
  meta: { jobId: string; sourceId: string };
  /** Live jobs run the log-only shadow comparison and count as live decision runs; a preview does neither. */
  mode?: 'live' | 'preview';
  /** The LLM generator; defaults to generateLlmTags (injectable for tests). */
  llmGenerator?: GeneratorFn;
}

export interface GenerateTagsOutput {
  tags: GeneratedTag[];
  /** The engine chosen for the request (Jev may still have handed categories to the LLM). */
  engine: TagEngine;
  /** Categories that went to the LLM, including Jev fallbacks. */
  llmCategories: string[];
}

/** Whether Jev's answers become the tags: desk email, a private engine, and both CAC flags on. */
export async function shouldUseJev(sourceType: string): Promise<boolean> {
  if (sourceType !== DESK_EMAIL_SOURCE_TYPE || !isPrivateDecisionEngineConfigured()) return false;
  const cacConfig = await AgentsConfig.fetch();
  return cacConfig.shadowTagGenerationEnabled && cacConfig.tagGenerationJevEnabled;
}

/**
 * The one tag-generation path, shared by pipeline jobs and the config preview.
 *
 * Only `llm` categories are generated (manual ones are skipped). In Jev mode, Jev is asked the
 * categories it can take (see buildQuestions); everything it can't be asked, didn't answer, or
 * answered unusably goes to the LLM, and a failed Jev call sends every category to the LLM. So
 * every llm category is always attempted, and an LLM failure throws (Bull retries the job).
 */
export async function generateTagsForContext({
  context,
  categories,
  sourceType,
  workspaceId,
  meta,
  mode = 'live',
  llmGenerator = generateLlmTags,
}: GenerateTagsInput): Promise<GenerateTagsOutput> {
  const generatable = Object.fromEntries(Object.entries(categories).filter(([, c]) => c.method === 'llm'));
  if (Object.keys(generatable).length === 0) return { tags: [], engine: 'llm', llmCategories: [] };

  const useJev = await shouldUseJev(sourceType);
  const generated: GeneratedTag[] = [];

  if (useJev) {
    const asked = Object.keys(buildQuestions(generatable));
    const jev = await generateJevTags(context, generatable, workspaceId, { role: mode === 'live' ? 'live' : 'shadow' });
    if (jev.failure) {
      logger.warn(`[TAG][GENERATE] Jev gave no answer for ${meta.sourceId} (${jev.failure}); falling back to LLM`, {
        ...meta,
        reason: jev.failure,
        categories: asked,
      });
    }
    generated.push(...jev.tags);

    const answered = new Set(jev.tags.map((t) => t.category));
    const rest = Object.fromEntries(Object.entries(generatable).filter(([name]) => !answered.has(name)));
    const unanswered = asked.filter((name) => !answered.has(name));
    if (!jev.failure && unanswered.length > 0) {
      logger.info(`[TAG][GENERATE] Jev left ${unanswered.join(', ')} unanswered for ${meta.sourceId}; asking LLM`, meta);
    }
    if (Object.keys(rest).length > 0) generated.push(...(await llmGenerator(context, rest, workspaceId)));
    return { tags: generated, engine: 'jev', llmCategories: Object.keys(rest) };
  }

  generated.push(...(await llmGenerator(context, generatable, workspaceId)));
  // Log-only. Not awaited so a slow candidate cannot hold the job's Bull lock.
  if (mode === 'live') {
    void runShadowTagGeneration(context, generatable, generated, { ...meta, sourceType }, workspaceId);
  }
  return { tags: generated, engine: 'llm', llmCategories: Object.keys(generatable) };
}
