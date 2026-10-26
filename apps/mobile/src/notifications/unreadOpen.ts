import type { ChatDirectOpenIntent } from '@/src/features/chat/navigation/chatOpenIntent';

import type { ChatRouteTarget } from './types';

type StoredStatus = {
  lastViewedAt: number;
  lastViewedConversationId?: string;
  unreadCount: number;
};

/**
 * A message in a channel or DM that arrived after I last read it opens at the New messages
 * divider, as in WhatsApp, Telegram and Signal. Thread replies, and anything already read,
 * open on the message itself. Ticket and desk taps never get here.
 */
export const notificationUnreadOpen = (
  target: Pick<ChatRouteTarget, 'threadId' | 'createdAt' | 'sentAt'>,
  status: StoredStatus | null,
): NonNullable<ChatDirectOpenIntent['unread']> | null => {
  if (target.threadId || !status) {
    return null;
  }
  // The conversation's time when the push carries it, else the time it says it was sent.
  const notifiedAt = Number(target.createdAt ?? target.sentAt);
  if (
    !Number.isFinite(notifiedAt) ||
    status.lastViewedAt <= 0 ||
    notifiedAt <= status.lastViewedAt
  ) {
    return null;
  }
  return {
    lastViewedAt: status.lastViewedAt,
    lastActivityAt: notifiedAt,
    ...(status.lastViewedConversationId
      ? { lastViewedConversationId: status.lastViewedConversationId }
      : {}),
    count: status.unreadCount,
  };
};
