import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useAuth } from '@/src/contexts/AuthContext';
import { executeFallbackQueries } from '@/src/services/zeroFallbackClient';
import { queries } from '@/src/zero/queries';
import { subscribeDirectory } from './directory/store';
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

/**
 * Refreshes recent chats into SQLite at start and whenever the app returns to the foreground.
 * On a new install the directory may arrive after the first run: until a run finds a chat to
 * ask for, each change to my channels runs it again.
 */
export function useRefreshRecentChats(enabled: boolean): void {
  const { user } = useAuth();
  const userId = user?.user_id;
  const workspaceId = user?.workspaceId;
  useEffect(() => {
    if (!enabled || !userId || !workspaceId) return;
    let last = 0;
    let running = false;
    let foundChats = false;
    let changedWhileRunning = false;
    let stopped = false;
    const refresh = (): void => {
      running = true;
      changedWhileRunning = false;
      last = Date.now();
      void refreshRecentChats({ userId, workspaceId }, fetchLatestPages)
        .then(stored => {
          if (stored !== null) foundChats = true;
        })
        .catch(() => undefined)
        .finally(() => {
          running = false;
          if (changedWhileRunning && !foundChats && !stopped) refresh();
        });
    };
    const run = (): void => {
      if (!running && Date.now() - last >= MIN_GAP_MS) refresh();
    };
    run();
    const sub = AppState.addEventListener('change', state => state === 'active' && run());
    const unsubscribe = subscribeDirectory('channel_user_status', () => {
      if (foundChats) return;
      if (running) changedWhileRunning = true;
      else refresh();
    });
    return (): void => {
      stopped = true;
      sub.remove();
      unsubscribe();
    };
  }, [enabled, userId, workspaceId]);
}
