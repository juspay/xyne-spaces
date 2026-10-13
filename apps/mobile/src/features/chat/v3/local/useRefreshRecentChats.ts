import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useAuth } from '@/src/contexts/AuthContext';
import { executeFallbackQueries } from '@/src/services/zeroFallbackClient';
import { queries } from '@/src/zero/queries';
import { refreshRecentChats, type FetchLatestPages } from './sync/refreshRecent';

// Foreground switches can be frequent; one refresh a minute is enough.
const MIN_GAP_MS = 60_000;

const fetchLatestPages: FetchLatestPages = async (channelIds, limit) => {
  const requests = channelIds.map(channelId =>
    queries.channelLatestMultipleConversationsV3({ channelId, isMember: true, limit }),
  );
  const { results } = await executeFallbackQueries(
    requests.map(r => ({ name: r.query.queryName, args: r.args })),
  );
  return results.map(r => r.data);
};

/** Refreshes recent chats into SQLite at start and whenever the app returns to the foreground. */
export function useRefreshRecentChats(enabled: boolean): void {
  const { user } = useAuth();
  const userId = user?.user_id;
  const workspaceId = user?.workspaceId;
  useEffect(() => {
    if (!enabled || !userId || !workspaceId) return;
    let last = 0;
    const run = (): void => {
      if (Date.now() - last < MIN_GAP_MS) return;
      last = Date.now();
      void refreshRecentChats({ userId, workspaceId }, fetchLatestPages).catch(() => undefined);
    };
    run();
    const sub = AppState.addEventListener('change', state => state === 'active' && run());
    return (): void => sub.remove();
  }, [enabled, userId, workspaceId]);
}
