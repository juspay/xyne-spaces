import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { BookmarkEntityType, type Channel, type User } from '@xyne/shared';

import { useUserBookmarks } from '@/src/hooks/useUserBookmarks';

import { currentChatDb } from '../local/chatDb';
import { useLocalChannel, useLocalSelf } from '../local/directory/useDirectory';
import { pendingOps, subscribeOps } from '../local/ops/store';

export type ChatSubscriptions = {
  channel: Channel | undefined;
  self: User | undefined;
  /** Whether a message shows as bookmarked. Its identity changes exactly when that may change. */
  isBookmarked: (messageId: string) => boolean;
};

// `+id` / `-id` for each bookmark add / remove still on its way, oldest first.
const pendingBookmarksKey = (): string => {
  const db = currentChatDb();
  if (!db) return '';
  return pendingOps(db)
    .flatMap(({ args }) =>
      args.kind === 'bookmark' && args.mode !== 'update'
        ? [`${args.mode === 'add' ? '+' : '-'}${args.messageId}`]
        : [],
    )
    .join('|');
};

/**
 * Bookmark adds and removes on their way to the server, by message (the latest wins). Offline Zero
 * may have turned the change away, so until the server answers it is shown from the op.
 */
export const usePendingBookmarks = (): ReadonlyMap<string, boolean> => {
  const key = useSyncExternalStore(subscribeOps, pendingBookmarksKey);
  return useMemo(
    () => new Map(key ? key.split('|').map(p => [p.slice(1), p.startsWith('+')] as const) : []),
    [key],
  );
};

/**
 * Channel / self / bookmark lookups the rows need. Not a message window.
 * Channel and self come from the SQLite store; users and reactions are read per row.
 * Per-row unsent state stays on the row (`useUnsentMessage`).
 *
 * Bookmarks are the live query while the chat is open: it also refreshes the cache the reminder
 * labels read, so a change made elsewhere or sent after a restart shows without opening a menu.
 */
export const useChatSubscriptions = (channelId: string): ChatSubscriptions => {
  const channel = useLocalChannel(channelId);
  const self = useLocalSelf();
  const { isEntityBookmarked } = useUserBookmarks({ enabled: true });
  const pending = usePendingBookmarks();
  const isBookmarked = useCallback(
    (messageId: string): boolean =>
      pending.get(messageId) ?? Boolean(isEntityBookmarked(messageId, BookmarkEntityType.MESSAGE)),
    [pending, isEntityBookmarked],
  );
  return useMemo(() => ({ channel, self, isBookmarked }), [channel, self, isBookmarked]);
};
