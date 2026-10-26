export type UnreadOpenInput = {
  unreadCount?: number | undefined;
  unreadLastViewedAt?: number | undefined;
  unreadLastActivityAt?: number | undefined;
  unreadLastViewedConversationId?: string | undefined;
};

export const getUnreadOpenParams = ({
  unreadCount,
  unreadLastViewedAt,
  unreadLastActivityAt,
  unreadLastViewedConversationId,
}: UnreadOpenInput): Record<string, string> => {
  const hasValidLastViewedAt =
    typeof unreadLastViewedAt === 'number' &&
    Number.isFinite(unreadLastViewedAt) &&
    unreadLastViewedAt > 0;
  const hasUnreadCount = typeof unreadCount === 'number' && unreadCount > 0;
  const hasNewerActivity =
    hasValidLastViewedAt &&
    typeof unreadLastActivityAt === 'number' &&
    unreadLastActivityAt > unreadLastViewedAt;
  if (!hasValidLastViewedAt || (!hasUnreadCount && !hasNewerActivity)) {
    // The singular chat route reuses its mounted screen. Explicitly clear the
    // mode so a previous unread-open route cannot leak into a normal open.
    return { unreadOpen: '0' };
  }

  return {
    unreadOpen: '1',
    unreadCount: String(unreadCount ?? 0),
    unreadLastViewedAt: String(unreadLastViewedAt),
    ...(unreadLastViewedConversationId ? { unreadLastViewedConversationId } : {}),
    ...(typeof unreadLastActivityAt === 'number'
      ? { unreadLastActivityAt: String(unreadLastActivityAt) }
      : {}),
  };
};
