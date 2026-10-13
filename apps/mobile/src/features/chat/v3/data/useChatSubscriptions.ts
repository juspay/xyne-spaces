import { useMemo } from 'react';
import type { Channel, User } from '@xyne/shared';

import { useUserBookmarks, type UseUserBookmarksReturn } from '@/src/hooks/useUserBookmarks';

import { useLocalChannel, useLocalSelf } from '../local/directory/useDirectory';

export type ChatSubscriptions = {
  channel: Channel | undefined;
  self: User | undefined;
  bookmarks: UseUserBookmarksReturn;
};

/**
 * Channel / self / bookmark lookups the rows need. Not a message window.
 * Channel and self come from the SQLite store; users and reactions are read per row.
 * Per-row unsent state stays on the row (`useUnsentMessage`).
 *
 * `useUserBookmarks()` defaults to cache-only (`enabled: false`) — the
 * library's indicator path, not a live query.
 */
export const useChatSubscriptions = (channelId: string): ChatSubscriptions => {
  const channel = useLocalChannel(channelId);
  const self = useLocalSelf();
  const bookmarks = useUserBookmarks();
  return useMemo(() => ({ channel, self, bookmarks }), [channel, self, bookmarks]);
};
