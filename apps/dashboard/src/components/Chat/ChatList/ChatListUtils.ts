import { stripDlpTokens } from '@xyne/shared';
import { QueryResultType } from '@rocicorp/zero';
import { queries } from '../../../zero/queries';
import { MessageType, parseAppliedTags, visibleTags } from '@xyne/shared';
import {
  getInitialMessageFromConversation,
  isTicketCardOnlyMessage,
} from '../../../utils/conversationMessageHelpers';
import {
  isUndecryptableMessage,
  UNDECRYPTABLE_MESSAGE_TEXT,
} from '../../../utils/undecryptableMessage';

// Type definitions for utility functions
export type ThreadMessage = QueryResultType<typeof queries.channelAndThreadMessagesV2>[number];

type ChatListConversation = QueryResultType<typeof queries.channelConversationsPaginatedV3>[number];

export type CombinedMessageItem =
  | {
      type: 'conversation';
      data: ChatListConversation;
      createdAt: Date;
    }
  | {
      type: 'thread-message';
      data: ThreadMessage;
      createdAt: Date;
    };
/**
 * Extract origin conversation ID from URL hash
 * Example: #origin=9d305bdb-2a05-4833-8bd2-1d4e911db695 → 9d305bdb-2a05-4833-8bd2-1d4e911db695
 */
export const extractOriginFromHash = (hash: string): string | null => {
  if (!hash) return null;

  const match = hash.match(/origin=([^&]+)/);
  return match?.[1] ?? null;
};

/**
 * Extract message ID from URL hash
 * Example: #origin=abc123&messageId=xyz789 → xyz789
 */
export const extractMessageIdFromHash = (hash: string): string | null => {
  if (!hash) return null;

  const match = hash.match(/messageId=([^&]+)/);
  return match?.[1] ?? null;
};

/**
 * Helper function to determine if avatar should be shown
 * Shows avatar when:
 * - It's the first message
 * - Different sender than previous message
 * - Previous message was a conversation with replies
 *
 * `showThreadTags` is the reader's own preference: a tag chip only breaks grouping for
 * someone who has the chips turned on.
 */
export const shouldShowAvatar = (
  currentItem: CombinedMessageItem,
  prevItem: CombinedMessageItem | null,
  showThreadTags: boolean,
): boolean => {
  if (!prevItem) return true;

  const isSameDayMessege = (): boolean => {
    const createdAt = currentItem.createdAt;
    const createAtPrevItem = prevItem.createdAt;
    const d1 = new Date(createdAt);
    const d2 = new Date(createAtPrevItem);

    return (
      d1.getFullYear() === d2.getFullYear() &&
      d1.getMonth() === d2.getMonth() &&
      d1.getDate() === d2.getDate()
    );
  };

  // Always show avatar for call messages
  const isCurrentItemCallMessage = (): boolean => {
    if (currentItem.type === 'conversation') {
      const initialMessage = getInitialMessageFromConversation(currentItem.data);
      const metadata = initialMessage?.metadata as Record<string, unknown> | null;
      return metadata?.['isCallMessage'] === true;
    }
    const metadata = currentItem.data.metadata as Record<string, unknown> | null;
    return metadata?.['isCallMessage'] === true;
  };

  const isPreviousItemAnActivity = (): boolean => {
    if (prevItem.type !== 'conversation') return false;

    const previousMessage = getInitialMessageFromConversation(prevItem.data);
    const prevMsgMetadataasRecord = previousMessage?.metadata as Record<string, unknown> | null;
    return (
      previousMessage?.msgType === MessageType.SYSTEM &&
      prevMsgMetadataasRecord?.['isTicketActivity'] === true
    );
  };

  // A tagged thread shows its chip beside the name and timestamp, so it needs its own
  // header row — grouped under the previous message there is nowhere to put it. Only when
  // the reader has chips switched on: the classifier tags nearly every thread, so applying
  // this unconditionally un-clubs the whole channel for people who see no chips at all.
  // Goes through the shared parser so removed tags — which render nothing — don't count.
  const hasVisibleThreadTag = (): boolean => {
    if (!showThreadTags) return false;
    if (currentItem.type !== 'conversation') return false;
    return visibleTags(parseAppliedTags(currentItem.data.threadType)).length > 0;
  };

  if (hasVisibleThreadTag()) return true;
  if (isCurrentItemCallMessage()) return true;
  if (!isSameDayMessege()) return true;

  if (isPreviousItemAnActivity()) return true;

  const getCurrentSenderId = (item: CombinedMessageItem): string => {
    if (item.type === 'conversation') {
      return item.data.createdBy;
    }
    return item.data.senderId;
  };

  // Check if previous message is a system message
  const isPreviousMessageSystem = (): boolean => {
    if (prevItem.type === 'conversation') {
      const prevInitialMessage = getInitialMessageFromConversation(prevItem.data);
      return prevInitialMessage?.msgType === MessageType.SYSTEM;
    }
    return prevItem.data.msgType === MessageType.SYSTEM;
  };

  const isTicketCardOnlyItem = (item: CombinedMessageItem): boolean =>
    item.type === 'conversation' &&
    isTicketCardOnlyMessage(getInitialMessageFromConversation(item.data), item.data);

  // Always show avatar after a system message
  if (
    isPreviousMessageSystem() &&
    !(isTicketCardOnlyItem(currentItem) && isTicketCardOnlyItem(prevItem))
  )
    return true;

  const currentSenderId = getCurrentSenderId(currentItem);
  const prevSenderId = getCurrentSenderId(prevItem);

  if (currentSenderId !== prevSenderId) return true;
  // --- TIME-GAP LOGIC ---

  const TIME_THRESHOLD_MS = 5 * 60 * 1000; // 5 minute threshold

  const currentTs = new Date(currentItem.createdAt).getTime();
  const prevTs = new Date(prevItem.createdAt).getTime();

  // If the gap between messages is > 5 minute, force avatar to reappear
  if (currentTs - prevTs > TIME_THRESHOLD_MS) {
    return true;
  }

  if (prevItem.type === 'conversation') {
    if ((prevItem.data.replyCount ?? 0) > 0) {
      return true;
    }
  }

  return false;
};

/**
 * Helper function to create message preview from HTML content
 * Extracts plain text and truncates to 50 characters
 */
export const createMessagePreview = (rawContent: string | undefined): string => {
  if (!rawContent) return '';
  if (isUndecryptableMessage(rawContent)) return UNDECRYPTABLE_MESSAGE_TEXT;
  // A hidden-value (DLP) token, in either stored form, becomes its placeholder (`[PHONE]`).
  const content = stripDlpTokens(rawContent);

  const getPlainText = (html: string): string => {
    if (typeof DOMParser === 'undefined') return ''; // Handle server-side rendering
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    return doc.body.textContent || '';
  };

  const plainText = getPlainText(content).trim();
  const preview = plainText.substring(0, 50);
  return `"${preview}${plainText.length > 50 ? '...' : ''}"`;
};
