import type { ChatDirectOpenIntent } from '@/src/features/chat/navigation/chatOpenIntent';
import { getUnreadOpenParams } from '@/src/features/chat/unread/unreadOpenParams';

export type NotificationUnreadOpen = NonNullable<ChatDirectOpenIntent['unread']>;

export type NotificationChannelStatus = {
  unreadCount?: number | undefined;
  lastViewedAt?: number | undefined;
  lastActivityAtMs?: number | undefined;
  lastViewedConversationId?: string | undefined;
};

/**
 * Opens a notified main chat like an unread list tap, or null when the notified message is not
 * newer than what the user last viewed (or its time or the stored status is unknown) and the open
 * should land on the message.
 */
export const getNotificationUnreadOpen = (
  messageTime: number | undefined,
  status: NotificationChannelStatus | undefined,
): NotificationUnreadOpen | null => {
  const lastViewedAt = status?.lastViewedAt;
  if (messageTime === undefined || !Number.isFinite(messageTime)) return null;
  if (typeof lastViewedAt !== 'number' || !(lastViewedAt > 0) || lastViewedAt >= messageTime) {
    return null;
  }
  // The row may not have synced the notified message yet, so its own activity
  // time can trail the push; the divider logic needs the newer of the two.
  const unread: NotificationUnreadOpen = {
    lastViewedAt,
    lastActivityAt: Math.max(status?.lastActivityAtMs ?? 0, messageTime),
    ...(status?.lastViewedConversationId
      ? { lastViewedConversationId: status.lastViewedConversationId }
      : {}),
    ...(status?.unreadCount !== undefined ? { count: status.unreadCount } : {}),
  };
  const params = getUnreadOpenParams({
    unreadCount: unread.count,
    unreadLastViewedAt: unread.lastViewedAt,
    unreadLastActivityAt: unread.lastActivityAt,
    unreadLastViewedConversationId: unread.lastViewedConversationId,
  });
  return params['unreadOpen'] === '1' ? unread : null;
};

type ChannelRowStatus = Omit<NotificationChannelStatus, 'unreadCount'> & {
  messageUnreadCount?: number | undefined;
};
type DmRowStatus = NotificationChannelStatus;

export type NotificationUnreadOpenInput = {
  isCurrentChat: boolean;
  scopeType: string | undefined;
  /** Conversation cursor of the notified main-chat message, when known. */
  createdAt: number | undefined;
  /** When the tapped notification was sent. */
  sentAt: number | undefined;
  /** Chat V3: the status stored in SQLite. Chat V2 reads the list rows instead. */
  storedStatus?: NotificationChannelStatus | null | undefined;
  channelRow: ChannelRowStatus | undefined;
  dmRow: DmRowStatus | undefined;
};

/**
 * The unread open for a main-chat notification tap. Inside the chat itself the stored last view
 * is stale, so that open lands on the message.
 */
export const resolveNotificationUnreadOpen = ({
  isCurrentChat,
  scopeType,
  createdAt,
  sentAt,
  storedStatus,
  channelRow,
  dmRow,
}: NotificationUnreadOpenInput): NotificationUnreadOpen | null => {
  if (isCurrentChat) return null;
  const isDm = scopeType === 'DM' || scopeType === 'GROUP_DM';
  const status: NotificationChannelStatus | undefined =
    storedStatus !== undefined
      ? (storedStatus ?? undefined)
      : isDm
        ? dmRow
        : channelRow && { ...channelRow, unreadCount: channelRow.messageUnreadCount };
  return getNotificationUnreadOpen(createdAt ?? sentAt, status);
};
