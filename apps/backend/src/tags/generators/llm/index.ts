/**
 * AI tag generation. The backend reads only the picked category and tag names (fact `tagPicks` of
 * the `tags` gateway answer); each tag's reason comes back sealed for the workspace (compose
 * `replyJsonText` on the sealed reply) and is stored in Tag.reason as it is.
 */
import type { UnreadableString } from '@xyne/spec';
import { replyJsonTextTemplate } from '@xyne/spec';
import { OrgLLMServiceAccountPurpose } from '@xyne/shared';
import { unreadableText, type UnreadableText } from '@/services/encryption/egress';
import { AgentsConfig } from '../../../agents/config.js';
import { logLLMCallStart, logLLMError } from '../../../agents/agentLogger.js';
import { logger } from '../../../utils/logger.js';
import { config as appConfig } from '../../../config/env.js';
import { orgLLMCredentialService } from '../../../services/orgLLMCredentialService.js';
import { chatCompletionUnreadable } from '../../../services/llm/llmTransport.js';
import { composeBatch } from '../../../services/encryption/unreadableBuilder.js';
import type { CategoryConfig, GeneratedTag } from '../../types.js';
import { validateGeneratedTags } from '../validate.js';

const AGENT_NAME = 'TagGeneratorLLM';

function renderCategoryBlock(name: string, category: CategoryConfig): string {
  const instructions = category.prompt ?? 'Use your judgement.';
  const allowedTags = category.tags && category.tags.length > 0 ? category.tags.join(', ') : 'no fixed list';
  const blacklistedTags = category.blacklist && category.blacklist.length > 0 ? category.blacklist.join(', ') : 'none';
  const maxTags = category.count !== undefined ? String(category.count) : 'no limit';
  const allowNewTags = category.is_new_tag_allowed ? 'yes' : 'no';

  return `Category "${name}":
- Instructions: ${instructions}
- Allowed tags: ${allowedTags}
- Blacklisted tags: ${blacklistedTags}
- Max tags for this category: ${maxTags}
- You MAY invent new tags for this category: ${allowNewTags}`;
}

function buildSystemPrompt(categories: Record<string, CategoryConfig>): string {
  const categoryBlocks = Object.entries(categories)
    .map(([name, category]) => renderCategoryBlock(name, category))
    .join('\n\n');

  return `You are a tagging assistant. The CONTEXT below is an email thread. It may contain one or more emails labeled as follows:
- [Previous conversation]: earlier emails in the thread, provided as background context only
- [Latest email]: the most recent email — this is what you must base your tagging decision on

Base your tags on the [Latest email]. Use [Previous conversation] emails only to understand background context (e.g. who the customer is, what the original issue was).

HOW TO DECIDE TAGS, FOR EACH CATEGORY BELOW:
1. You MUST always output a tag for every category listed below — including for spam, bounce, marketing, or automated emails. Never skip a category entirely.
   If the [Latest email] has no clear signal for a category, use the most appropriate fallback:
   - For category "priority": use "low"
   - For category "sentiment": use "neutral"
   - For any other category (e.g. for "merchant", prefer "others" if it is in the Allowed tags): pick the most neutral or lowest-priority tag from that category's Allowed tags list. If no neutral tag exists in Allowed tags AND "You MAY invent new tags for this category" is "yes", create a generic neutral tag (e.g. "others", "general", or "low") that fits the category.
2. Look at "Allowed tags" - this is the existing list of tags already defined for this category. Prefer reusing one of these if it fits.
3. Only if none of the allowed tags fit, AND "You MAY invent new tags for this category" is "yes", you may create a new tag following the naming format below. If it says "no", you MUST pick only from "Allowed tags" - if none fit, use the fallback from rule 1.
4. Never output a tag listed under "Blacklisted tags".
5. Never output more than "Max tags for this category" tags for that category - pick the best matches if more could apply.

CATEGORIES:

${categoryBlocks}

OUTPUT FORMAT:
Return JSON only, with no extra text and no markdown, in exactly this shape:
{"tags":[{"category":"category-name","tag":"tag-name","reason":"short reason based on context"}]}

Tag and category names MUST be lowercase, hyphen-separated words only (e.g. "billing-issue", "high-priority"). Do not use spaces, underscores, or uppercase letters.
Reason MUST be a concise plain-language explanation grounded in the context.

Only use category names listed above. Every category must have a tag in the output.`;
}

/** The context as the user message; a sealed context stays one whole part, opened only at the egress gateway. */
function buildUserPrompt(context: string | UnreadableString): UnreadableText {
  return unreadableText`--- CONTEXT ---
${context}
--- END OF CONTEXT ---`;
}

const LLM_RETRY = { maxAttempts: 5, baseDelay: 2000, maxDelay: 16000 };
/** A generated tag whose reason is sealed for the workspace (never read here). */
export type LlmGeneratedTag = GeneratedTag & { reason?: UnreadableString };

export async function generateLlmTags(
  context: string | UnreadableString,
  categories: Record<string, CategoryConfig>,
  workspaceId: string,
): Promise<LlmGeneratedTag[]> {
  const cacConfig = await AgentsConfig.fetch();
  const modelName = cacConfig.tagGenerationModelName;
  const credential = await orgLLMCredentialService.getCredentialByWorkspaceId(
    workspaceId,
    OrgLLMServiceAccountPurpose.DEFAULT,
  );
  if (!credential) {
    throw new Error(`No active DEFAULT LiteLLM service account credential for workspace ${workspaceId}`);
  }

  logLLMCallStart(AGENT_NAME, modelName, 'ORG_LITELLM_SERVICE_ACCOUNT');
  let answer: Awaited<ReturnType<typeof chatCompletionUnreadable>>;
  for (let attempt = 1; ; attempt++) {
    try {
      answer = await chatCompletionUnreadable(
        {
          credential: { baseUrl: credential.baseUrl, apiKey: credential.apiKey },
          model: modelName,
          messages: [
            { role: 'system', content: buildSystemPrompt(categories) },
            { role: 'user', content: buildUserPrompt(context) },
          ],
          workspaceId,
          options: { temperature: 0.1, max_tokens: 8192, chat_template_kwargs: { enable_thinking: false } },
          timeoutMs: appConfig.tagGenerationLlmTimeoutMs,
          operation: AGENT_NAME,
        },
        'tags',
      );
      break;
    } catch (err) {
      if (attempt >= LLM_RETRY.maxAttempts) {
        logLLMError(AGENT_NAME, err);
        throw new Error(`LLM tag generation failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(LLM_RETRY.maxDelay, LLM_RETRY.baseDelay * 2 ** (attempt - 1))));
    }
  }

  const picks = answer.facts.tagPicks;
  if (!picks) {
    throw new Error('LLM tag output parse failed: the reply has no tags list');
  }
  const kept = validateGeneratedTags(picks, categories);

  // Each kept tag's reason, cut out of the sealed reply and sealed on its own (one call for all).
  const withReason = kept.filter((pick) => pick.hasReason);
  const reasons = await composeBatch(
    withReason.map((pick) => ({ template: replyJsonTextTemplate, inputs: { reply: answer.reply, path: ['tags', pick.index, 'reason'] } })),
    { workspaceId },
  );
  const reasonAt = new Map<number, UnreadableString>();
  withReason.forEach((pick, i) => {
    const result = reasons[i];
    if (result && !result.unchanged) reasonAt.set(pick.index, result.value);
  });

  const tags = kept.map(({ category, tag, index }) => ({ category, tag, reason: reasonAt.get(index) }));
  logger.info(`[${AGENT_NAME}] Success: generated ${tags.length} tag(s)`);
  return tags;
}
