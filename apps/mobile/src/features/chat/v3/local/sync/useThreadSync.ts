import { useEffect, useState } from 'react';
import { useIsFocused } from 'expo-router/react-navigation';

import { useAuth } from '@/src/contexts/AuthContext';
import {
  currentRowsOf,
  isCachedFallbackAnswer,
  useQuery,
  useZeroFallbackConfig,
} from '@/src/hooks/useQuery';
import { executeFallbackQueries } from '@/src/services/zeroFallbackClient';
import { useZeroSuspect } from '@/src/utils/zeroLiveness';
import { queries } from '@/src/zero/queries';

import { useChatDb } from '../chatDb';
import { refreshChatWhileSuspect } from './refreshRecent';
import { wholeSpan } from './spans';
import { createSyncWriter, submitWrite } from './syncWriter';
import { errorOf, useAskWhile, useRetryPause, type SyncStatus } from './syncStatus';

const noop = (): void => undefined;

/**
 * Keeps SQLite current for one thread (no UI output). A thread is small, so the
 * whole thread is live and every complete result confirms its entire history (unless a row is
 * still encrypted). While Zero is suspect (resumed on a connection it has not re-verified) its
 * results only upsert, and the thread comes from the server instead. So does the HTTP fallback's
 * cached copy, served before its refetch returns: it may predate replies Zero stored since.
 * Suspicion clearing does not re-run the write: only a Zero emission after it may confirm the
 * history.
 */
export function useThreadSync(thread: { channelId: string; threadId: string } | null): SyncStatus {
  const state = useChatDb();
  const db = state.status === 'ready' ? state.db : null;
  const { off, retry } = useRetryPause();
  const { user } = useAuth();
  const userId = user?.user_id;
  const workspaceId = user?.workspaceId;
  const suspect = useZeroSuspect();
  // Whether the HTTP fallback is asking: its refetch is then on the way.
  const { fallbackEnabled } = useZeroFallbackConfig();
  const focused = useIsFocused();
  const [write] = useState(createSyncWriter);
  const [done, setDone] = useState(false);
  const live = db !== null && thread !== null && !off;

  const result = useQuery(
    queries.threadConversationV2({
      conversationId: thread?.threadId ?? '',
      ...(thread ? { channelId: thread.channelId } : {}),
      isMember: true,
    }),
    { enabled: live },
  );
  const [, details] = result;
  // Not the earlier snapshot (even another thread's) the hook shows while rows are decrypting.
  const data = currentRowsOf(result);
  const cachedCopy = isCachedFallbackAnswer(result);

  const channelId = thread?.channelId ?? '';
  const threadId = thread?.threadId ?? '';
  const owner = { userId: userId ?? '', workspaceId: workspaceId ?? '' };
  // Suspicion clearing lets the ask settle: nothing else would tell the screen the thread is in.
  useAskWhile(
    suspect && focused && live && !!thread && !!owner.userId && !!owner.workspaceId,
    `${channelId}:${threadId}:${owner.userId}:${owner.workspaceId}:${live}`,
    () => {
      const request = queries.threadConversationV2({
        conversationId: threadId,
        channelId,
        isMember: true,
      });
      return refreshChatWhileSuspect(
        owner,
        { kind: 'thread', channelId, threadId },
        async () =>
          (await executeFallbackQueries([{ name: request.query.queryName, args: request.args }]))
            .results[0]?.data,
        () => setDone(true),
      );
    },
  );

  useEffect(() => {
    if (!db || !thread || !live || details.type !== 'complete') return;
    const unverified = suspect || cachedCopy;
    // A cached copy served while the fallback is not asking has no refetch coming: it settles.
    const waits = suspect || (cachedCopy && fallbackEnabled);
    if (!data) {
      if (!waits) setDone(true); // no such thread on the server: nothing to store or wait for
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
      waits ? noop : (): void => setDone(true),
      unverified,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs per Zero emission, not when suspicion clears
  }, [db, data, details.type, cachedCopy, fallbackEnabled, live]);

  return { latestDone: done, pageDone: true, error: errorOf(details), retry };
}
