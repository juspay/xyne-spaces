import { deskEmailTagContextTemplate, type UnreadableString } from '@xyne/spec';
import { EmailRepository } from '@/database/repositories/emailRepository';
import { composeSafe } from '@/services/encryption/unreadableBuilder';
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
 * The workspace and tag config key of a `desk-email` source, read from its email row: the email's own workspace and
 * the config of the channel the email is in.
 */
export async function deskEmailTagSource(sourceId: string): Promise<{ workspaceId: string; configKey: string }> {
  const email = await emailRepository.findById(sourceId);
  if (!email) {
    throw new Error(`[TAG-FRAMEWORK] desk-email source: email "${sourceId}" not found`);
  }
  return { workspaceId: email.workspaceId, configKey: deskEmailConfigKey(email.channelId) };
}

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

  // Subject and bodies are sealed: the deskEmailTagContext template builds the text (and strips
  // each body to its own new text) where it can be read.
  const context = await composeSafe(
    {
      template: deskEmailTagContextTemplate,
      inputs: {
        subject: email.subject,
        emails: thread.map((e, i) => ({
          label: i === thread.length - 1 ? '[Latest email]' : '[Previous conversation]',
          from: e.from,
          date: e.createdAt.toISOString(),
          body: e.body,
        })),
      },
      current: null,
    },
    { workspaceId: email.workspaceId },
  );
  if (context.unchanged) throw new Error('[TAG-FRAMEWORK] desk-email context: compose returned unchanged without a current value');
  return context.value;
}

export function registerDeskEmailTags(framework: TagGenerationPipeline): void {
  framework.registerContextBuilder(DESK_EMAIL_SOURCE_TYPE, (sourceId) => buildDeskEmailContext(sourceId));
}
