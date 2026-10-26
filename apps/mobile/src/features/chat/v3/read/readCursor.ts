export type ReadCursor = { conversationId: string; createdAt: number } | null;

export type VisibleRow = { conversationId: string; createdAt: number };

export type FlushDecision =
  | { kind: 'flush'; timestamp: number; conversationId: string }
  | { kind: 'defer' }
  | { kind: 'skip' };

export const advanceReadCursor = (
  cursor: ReadCursor,
  newestVisible: VisibleRow | null,
  atEnd: boolean,
): ReadCursor => {
  if (!atEnd || !newestVisible) {
    return cursor;
  }
  if (
    cursor &&
    cursor.conversationId === newestVisible.conversationId &&
    cursor.createdAt === newestVisible.createdAt
  ) {
    return cursor;
  }
  if (!cursor || newestVisible.createdAt >= cursor.createdAt) {
    return newestVisible;
  }
  return cursor;
};

/** The cursor with the channel it was read in: a screen reused for another channel must not carry it over. */
export type HeldCursor = { channelId: string; cursor: ReadCursor };

export const cursorOfChannel = (held: HeldCursor, channelId: string): ReadCursor =>
  held.channelId === channelId ? held.cursor : null;

export const advanceHeldCursor = (
  held: HeldCursor,
  channelId: string,
  newestVisible: VisibleRow | null,
  atEnd: boolean,
): HeldCursor => {
  const cursor = cursorOfChannel(held, channelId);
  const next = advanceReadCursor(cursor, newestVisible, atEnd);
  return next === cursor && held.channelId === channelId ? held : { channelId, cursor: next };
};

export const flushDecision = (
  reason: 'leave' | 'background' | 'viewing',
  cursor: ReadCursor,
  statusKnown: boolean,
  unreadJustSet: boolean,
  now: number,
): FlushDecision => {
  if (unreadJustSet) {
    return { kind: 'skip' };
  }
  if (!statusKnown) {
    return reason === 'viewing' ? { kind: 'skip' } : { kind: 'defer' };
  }
  if (reason === 'viewing' && !cursor) {
    return { kind: 'skip' };
  }
  const createdAt = cursor?.createdAt ?? 0;
  return {
    kind: 'flush',
    timestamp: Math.max(createdAt, now),
    conversationId: cursor?.conversationId ?? '',
  };
};
