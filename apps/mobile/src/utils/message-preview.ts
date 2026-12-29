import {
  MessageType,
  isForwardedMessageXml,
  parseForwardedMessageXml,
  type InitialMessageSummary,
} from '@xyne/shared';
import type { Conversation } from '@xyne/shared/machines';
import type { DmConversation } from '@/src/hooks/useDmsPaginatedMessagesV2';
import type { LastMessagePreview } from '@/src/types/dm-list-item';
import { stripHtmlTags } from '@/src/utils/htmlText';
import { directoryUserName } from '@/src/utils/mentionNames';
import { parseInitialMessageMdCached } from '@/src/features/chat/v2/paint/initialMessageCache';
import { previewableMessage, withUndecryptableMessage } from '@/src/utils/undecryptableMessage';

type ConversationWithAttachments = DmConversation & {
  initialMessageAttachments?: Conversation['initialMessageAttachments'];
};

/** A user mention, up to its closing tag or the next mention. */
const USER_MENTION =
  /<span\b(?=[^<>]*>)[^<>]*\bdata-user-id=["']([^"']*)["'][^<>]*>[^]*?(?=<\/span>|<span\b[^<>]*\bdata-user-id=|$)/gi;

/** A mention shows the person's own name, not the one the sender typed. */
function stripHtml(html: string): string {
  const named = html.replace(USER_MENTION, (mention, userId: string) => {
    const name = directoryUserName(userId);
    return name ? `@${name}` : mention;
  });
  return stripHtmlTags(named.replace(/<br\s*\/?>/gi, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function getInitialMessageFromConversation(
  conversation: { initial_message_md?: string | null },
  userId?: string,
) {
  const summary = parseInitialMessageMdCached(
    withUndecryptableMessage(conversation).initial_message_md,
  );
  if (!summary) return null;
  if (userId && summary.visibleTo && summary.visibleTo !== userId) return null;
  return summary;
}

export function getVisibleInitialMessageSummary(
  conversation: { initial_message_md?: string | null } | undefined,
  userId?: string,
) {
  if (!conversation) return null;
  return getInitialMessageFromConversation(conversation, userId);
}

/**
 * Builds the row preview from an already-parsed summary. The caller owns the
 * parse so it can cache it — `parseInitialMessageMd` splits and regex-scans the
 * whole message blob, and the DM list derives 100+ rows at a time.
 */
export function buildLastMessagePreviewFromSummary(
  summary: InitialMessageSummary | null | undefined,
  currentUserId: string,
  senderName?: string,
): LastMessagePreview {
  if (!summary) {
    return { variant: 'text', text: 'No messages yet' };
  }

  if (summary.isDeleted) {
    return { variant: 'text', text: 'Message deleted' };
  }

  if (summary.msgType === MessageType.FORWARDED && isForwardedMessageXml(summary.content)) {
    const parsed = parseForwardedMessageXml(summary.content);
    const text = stripHtml(parsed?.optionalText || parsed?.content || 'Forwarded a message');
    return { variant: 'text', text };
  }

  // Attachment-only messages can contain empty rich-text markup, such as <p></p>.
  // Choose the fallback after stripping HTML so the sender prefix is never left alone.
  const plain = stripHtml(previewableMessage(summary.content));
  const text = plain || (summary.hasAttachment ? 'Sent an attachment' : 'Message');

  const prefix =
    summary.senderId === currentUserId
      ? 'You: '
      : senderName
        ? `${senderName.split(' ')[0]}: `
        : '';

  return {
    variant: 'text',
    text: `${prefix}${text}`,
  };
}

export function buildLastMessagePreview(
  conversation: ConversationWithAttachments | undefined,
  currentUserId: string,
  senderName?: string,
): LastMessagePreview {
  if (!conversation) {
    return { variant: 'text', text: 'No messages yet' };
  }

  return buildLastMessagePreviewFromSummary(
    getInitialMessageFromConversation(conversation, currentUserId),
    currentUserId,
    senderName,
  );
}
