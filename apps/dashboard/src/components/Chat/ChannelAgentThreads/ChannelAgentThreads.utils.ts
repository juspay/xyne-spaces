import { marked } from 'marked';
import {
  CHANNEL_AGENT_THREADS_SHOWN,
  parseInitialMessageMd,
  parseRepliesMd,
  parseTicketMd,
} from '@xyne/shared';
import type { InitialMessageSummary } from '@xyne/shared';
import { htmlToPlainText } from '../../../utils/sanitizer';
import { isUndecryptableMessage } from '../../../utils/undecryptableMessage';
import type { AgentThreadRow, AgentThreadSource } from './ChannelAgentThreads.types';

export const UNREADABLE_THREAD_TEXT = "Couldn't display this message";
export const FALLBACK_THREAD_TEXT = 'Thread';
const PREVIEW_TEXT_LENGTH = 200;

function contentFormatOf(metadata: string | null | undefined): string | undefined {
  if (!metadata) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(metadata);
    if (parsed && typeof parsed === 'object' && 'contentFormat' in parsed) {
      const format = (parsed as { contentFormat?: unknown }).contentFormat;
      return typeof format === 'string' ? format : undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function messagePlainText(content: string, contentFormat?: string): string {
  const html = contentFormat === 'markdown' ? marked.parse(content, { async: false }) : content;
  return htmlToPlainText(html).replace(/\s+/g, ' ').trim().slice(0, PREVIEW_TEXT_LENGTH);
}

function rootMessageText(source: AgentThreadSource, summary: InitialMessageSummary | null): string {
  if (source.initial_message_md && isUndecryptableMessage(source.initial_message_md)) {
    return UNREADABLE_THREAD_TEXT;
  }
  if (!summary) {
    return FALLBACK_THREAD_TEXT;
  }
  if (isUndecryptableMessage(summary.content)) {
    return UNREADABLE_THREAD_TEXT;
  }
  const text = messagePlainText(summary.content, contentFormatOf(summary.metadata));
  if (text) {
    return text;
  }
  return source.initialMessage?.attachments[0]?.originalFilename ?? FALLBACK_THREAD_TEXT;
}

function ticketTitleOf(ticketMd: string | null | undefined): string {
  const title = parseTicketMd(ticketMd ?? null)?.title?.trim();
  return title && !isUndecryptableMessage(title) ? title : '';
}

export function toAgentThreadRow(source: AgentThreadSource): AgentThreadRow | null {
  const summary = parseInitialMessageMd(source.initial_message_md);
  if (summary?.isDeleted) {
    return null;
  }
  const latestReplierId = parseRepliesMd(source.replies_md).repliers.at(-1);
  const participant = source.participants[0];
  const lastReplyAt = participant?.lastReplyAt ?? null;
  const isTicket = Boolean(source.ticketId);
  const ticketTitle = isTicket ? ticketTitleOf(source.ticket_md) : '';
  const title = source.title?.trim();
  const customTitle = !isTicket && title && !isUndecryptableMessage(title) ? title : '';

  return {
    conversationId: source.conversationId,
    text: ticketTitle || customTitle || rootMessageText(source, summary),
    customTitle,
    avatarUserIds: [...new Set([source.createdBy, latestReplierId].filter(isPresent))],
    lastActivityAt: source.lastActivityAt,
    isUnread: lastReplyAt !== null && lastReplyAt > (participant?.lastReadAt ?? 0),
    isTicket,
  };
}

export function toAgentThreadRows(sources: readonly AgentThreadSource[]): AgentThreadRow[] {
  return sources
    .map(toAgentThreadRow)
    .filter(row => row !== null)
    .slice(0, CHANNEL_AGENT_THREADS_SHOWN);
}

function isPresent(value: string | undefined): value is string {
  return typeof value === 'string' && value.length > 0;
}
