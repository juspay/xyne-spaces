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
    // The singular chat route reuses its mounted screen with the params of the new open only
    // (`setParams` merges, though). State the mode outright so an earlier unread open's
    // params are never taken for this one.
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
