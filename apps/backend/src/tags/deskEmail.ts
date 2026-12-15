import { EmailRepository } from '@/database/repositories/emailRepository';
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

function stripHtml(html: string): string {
  // Remove Gmail attribution lines ("On Tue, Jun 23... wrote:") before blockquotes
  let text = html.replace(/<div[^>]*class="[^"]*gmail_attr[^"]*"[^>]*>[\s\S]*?<\/div>/gi, '');
  // Remove blockquote blocks (quoted previous emails in replies)
  text = text.replace(/<blockquote[\s\S]*?<\/blockquote>/gi, '');
  // Convert block-level closing tags to newlines before stripping
  text = text.replace(/<\/?(br|p|div|tr)[^>]*>/gi, '\n');
  // Strip all remaining HTML tags
  text = text.replace(/<[^>]+>/g, '');
  // Fallback: remove "On <date> <person> wrote:" lines from non-Gmail clients (Outlook, Apple Mail, etc.)
  text = text.replace(/On .+ wrote:\s*$/gm, '');
  // Decode common HTML entities
  text = text
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"');
  // Remove corporate email disclaimers (legal footers from various email clients/companies)
  const disclaimerPatterns = [
    /The information contained in this electronic mail[\s\S]*?$/i,
    /This e-?mail (and any attachments?)?[\s\S]*?confidential[\s\S]*?$/i,
    /This message (and any attachments?)?[\s\S]*?intended for[\s\S]*?$/i,
    /DISCLAIMER:[\s\S]*?$/i,
    /CONFIDENTIALITY NOTICE:[\s\S]*?$/i,
    /WARNING:[\s\S]*?virus[\s\S]*?$/i,
  ];
  for (const pattern of disclaimerPatterns) {
    text = text.replace(pattern, '');
  }
  // Collapse excessive blank lines
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

/** One email of a thread, as the desk-email context renders it. */
export interface DeskEmailContextEntry {
  from?: string | null;
  date?: Date | null;
  /** Raw body (HTML or plain text); stripped the same way for every caller. */
  body: string;
}

/**
 * The desk-email tag-generation context: subject, then each email oldest first, the last one
 * labeled `[Latest email]` and the rest `[Previous conversation]` (the labels the LLM system
 * prompt keys on). Shared by the live context builder and the config preview so both send
 * the model the same format.
 */
export function formatDeskEmailContext(subject: string, thread: DeskEmailContextEntry[]): string {
  const sections = thread.map((e, i) => {
    const label = i === thread.length - 1 ? '[Latest email]' : '[Previous conversation]';
    const header = [label, e.from ? `From: ${e.from}` : null, e.date ? `Date: ${e.date.toISOString()}` : null]
      .filter((line): line is string => line !== null)
      .join('\n');
    return `${header}\n\n${stripHtml(e.body)}`;
  });

  return `Subject: ${subject}\n\n${sections.join('\n\n---\n\n')}`;
}

/**
 * Context builder for sourceType `desk-email`.
 *
 * `sourceId` is an `Email.id`. The returned context is the ticket's thread
 * up to and including that email in chronological order (oldest first).
 * HTML is stripped and quoted blockquote content removed so each email
 * only contributes its own new text — no duplicate thread content.
 */
export async function buildDeskEmailContext(sourceId: string): Promise<string> {
  const email = await emailRepository.findById(sourceId);
  if (!email) {
    throw new Error(`[TAG-FRAMEWORK] desk-email context builder: email "${sourceId}" not found`);
  }

  const emails = await emailRepository.findByConversationIdOrdered(email.conversationId);
  const emailIndex = emails.findIndex((e) => e.id === sourceId);
  const thread = emailIndex === -1 ? emails : emails.slice(0, emailIndex + 1);

  return formatDeskEmailContext(
    email.subject,
    thread.map((e) => ({ from: e.from, date: e.createdAt, body: e.body })),
  );
}

export function registerDeskEmailTags(framework: TagGenerationPipeline): void {
  framework.registerContextBuilder(DESK_EMAIL_SOURCE_TYPE, (sourceId) => buildDeskEmailContext(sourceId));
}
