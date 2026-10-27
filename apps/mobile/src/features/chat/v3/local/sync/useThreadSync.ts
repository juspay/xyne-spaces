import { useEffect, useState } from 'react';

import { useQuery } from '@/src/hooks/useQuery';
import { queries } from '@/src/zero/queries';

import { useChatDb } from '../chatDb';
import { wholeSpan } from './spans';
import { createSyncWriter, submitWrite } from './syncWriter';
import { errorOf, useRetryPause, type SyncStatus } from './syncStatus';

/**
 * Keeps SQLite current for one thread (no UI output). A thread is small, so the
 * whole thread is live and every complete result confirms its entire history.
 */
export function useThreadSync(thread: { channelId: string; threadId: string } | null): SyncStatus {
  const state = useChatDb();
  const db = state.status === 'ready' ? state.db : null;
  const { off, retry } = useRetryPause();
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

  useEffect(() => {
    if (!db || !thread || !live || details.type !== 'complete') return;
    if (!data) {
      setDone(true); // no such thread on the server: nothing to store, nothing to wait for
      return;
    }
    const scope = `t:${thread.channelId}:${thread.threadId}`;
    const span = wholeSpan(
      data.messages.map(m => m.createdAt),
      Date.now(),
    );
    submitWrite(write, db, scope, 'thread', data.messages, span, () => setDone(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs per Zero emission
  }, [db, data, details.type, live]);

  return { latestDone: done, pageDone: true, error: errorOf(details), retry };
}
