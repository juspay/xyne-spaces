import { useEffect, useState } from 'react';
import { useIsFocused } from 'expo-router/react-navigation';

import { useAuth } from '@/src/contexts/AuthContext';
import { useQuery } from '@/src/hooks/useQuery';
import { executeFallbackQueries } from '@/src/services/zeroFallbackClient';
import { useZeroSuspect } from '@/src/utils/zeroLiveness';
import { queries } from '@/src/zero/queries';

import { useChatDb } from '../chatDb';
import { refreshChatWhileSuspect } from './refreshRecent';
import { wholeSpan } from './spans';
import { createSyncWriter, submitWrite } from './syncWriter';
import { errorOf, useRetryPause, type SyncStatus } from './syncStatus';

const noop = (): void => undefined;

/**
 * Keeps SQLite current for one thread (no UI output). A thread is small, so the
 * whole thread is live and every complete result confirms its entire history. While Zero is
 * suspect (resumed on a connection it has not re-verified) its results only upsert, and the
 * thread comes from the server instead. Suspicion clearing does not re-run the write: only a
 * Zero emission after it may confirm the history.
 */
export function useThreadSync(thread: { channelId: string; threadId: string } | null): SyncStatus {
  const state = useChatDb();
  const db = state.status === 'ready' ? state.db : null;
  const { off, retry } = useRetryPause();
  const { user } = useAuth();
  const userId = user?.user_id;
  const workspaceId = user?.workspaceId;
  const suspect = useZeroSuspect();
  const focused = useIsFocused();
  const [write] = useState(createSyncWriter);
  const [done, setDone] = useState(false);
  const live = db !== null && thread !== null && !off;

  const [data, details] = useQuery(
    queries.threadConversationV2({
      conversationId: thread?.threadId ?? '',
      ...(thread ? { channelId: thread.channelId } : {}),
      isMember: true,
    }),
    { enabled: live },
  );

  const channelId = thread?.channelId;
  const threadId = thread?.threadId;
  useEffect(() => {
    if (!suspect || !focused || !live || !channelId || !threadId || !userId || !workspaceId) return;
    const request = queries.threadConversationV2({
      conversationId: threadId,
      channelId,
      isMember: true,
    });
    return refreshChatWhileSuspect(
      { userId, workspaceId },
      { kind: 'thread', channelId, threadId },
      async () =>
        (await executeFallbackQueries([{ name: request.query.queryName, args: request.args }]))
          .results[0]?.data,
      () => setDone(true),
    );
  }, [suspect, focused, live, channelId, threadId, userId, workspaceId]);

  useEffect(() => {
    if (!db || !thread || !live || details.type !== 'complete') return;
    if (!data) {
      if (!suspect) setDone(true); // no such thread on the server: nothing to store or wait for
      return;
    }
    const scope = `t:${thread.channelId}:${thread.threadId}`;
    const span = wholeSpan(
      data.messages.map(m => m.createdAt),
      Date.now(),
    );
    submitWrite(
      write,
      db,
      scope,
      'thread',
      data.messages,
      span,
      suspect ? noop : () => setDone(true),
      suspect,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs per Zero emission, not when suspicion clears
  }, [db, data, details.type, live]);

  return { latestDone: done, pageDone: true, error: errorOf(details), retry };
}
