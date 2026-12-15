import { joinTextTemplate, type ComposeInputs, type UnreadableString } from '@xyne/spec';
import { EmailRepository } from '@/database/repositories/emailRepository';
import { composeSafe } from '@/services/encryption/sealedBuilder';
import type { TagGenerationPipeline } from './pipeline';
import type { TagsConfigShape } from './types';

export const DESK_EMAIL_SOURCE_TYPE = 'desk-email';

export const DEFAULT_DESK_EMAIL_CONFIG: TagsConfigShape = {
  categories: {
    priority: {
      method: 'llm',
      color: '#ef4444',
      tags: ['low', 'medium', 'high', 'critical'],
      count: 1,
      is_new_tag_allowed: false,
      prompt: 'Assess the urgency of the latest email. Use "critical" for system outages, data loss, or complete blockers affecting the customer\'s business operations. Use "high" for time-sensitive issues, broken core features, or very frustrated customers needing immediate attention. Use "medium" for issues that are impacting the customer but have a workaround, or need attention within a day or two. Use "low" for general questions, minor inconveniences, or non-urgent requests.',
    },
    sentiment: {
      method: 'llm',
      color: '#8b5cf6',
      tags: ['positive', 'neutral', 'negative'],
      count: 1,
      is_new_tag_allowed: false,
      prompt: 'Assess the overall tone and sentiment of the customer in the latest email. Use "positive" for satisfied or appreciative tone, "negative" for frustrated or angry tone, and "neutral" for factual or calm tone.',
    },
  },
};

export function deskEmailConfigKey(channelId: string): string {
  return `desk-channel:${channelId}`;
}

const emailRepository = new EmailRepository();

/**
 * Context builder for sourceType `desk-email`.
 *
 * `sourceId` is an `Email.id`. The returned context is the ticket's thread
 * up to and including that email in chronological order (oldest first).
 * HTML is stripped and quoted blockquote content removed so each email
 * only contributes its own new text — no duplicate thread content.
 */
export async function buildDeskEmailContext(sourceId: string): Promise<UnreadableString> {
  const email = await emailRepository.findById(sourceId);
  if (!email) {
    throw new Error(`[TAG-FRAMEWORK] desk-email context builder: email "${sourceId}" not found`);
  }

  const emails = await emailRepository.findByConversationIdOrdered(email.conversationId);
  const emailIndex = emails.findIndex((e) => e.id === sourceId);
  const thread = emailIndex === -1 ? emails : emails.slice(0, emailIndex + 1);

  // Subject and bodies are sealed: the context is built by the encryption service (joinText; each
  // body's own text by the emailOwnText step) and stays sealed up to the model.
  const parts: ComposeInputs<typeof joinTextTemplate>['parts'] = ['Subject: ', { sealed: email.subject }, '\n\n'];
  thread.forEach((e, i) => {
    const label = i === thread.length - 1 ? '[Latest email]' : '[Previous conversation]';
    if (i > 0) parts.push('\n\n---\n\n');
    parts.push(`${label}\nFrom: ${e.from}\nDate: ${e.createdAt.toISOString()}\n\n`, { sealed: e.body, steps: ['emailOwnText'] });
  });

  const result = await composeSafe({ template: joinTextTemplate, inputs: { parts } }, { workspaceId: email.workspaceId });
  if (result.unchanged) throw new Error('[TAG-FRAMEWORK] desk-email context: compose returned no value');
  return result.value;
}

export function registerDeskEmailTags(framework: TagGenerationPipeline): void {
  framework.registerContextBuilder(DESK_EMAIL_SOURCE_TYPE, (sourceId) => buildDeskEmailContext(sourceId));
}
