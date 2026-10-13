import { useEffect, useRef, useState } from 'react';

import { useQuery } from '@/src/hooks/useQuery';
import { queries } from '@/src/zero/queries';

import { useChatDb } from '../chatDb';
import { pagesOf, type SyncRequest } from './requests';
import { fitsPage, confirmedSpan, LATEST_LIMIT, PAGE_LIMIT, type PageKind } from './spans';
import { createSyncWriter, submitWrite } from './syncWriter';
import { errorOf, useRetryPause, type SyncStatus } from './syncStatus';

type Row = { createdAt: number };

// Cursors whose stored page was re-fetched this session, per scope.
const refreshed = new Map<string, Set<number>>();

/**
 * Keeps SQLite current for one channel (no UI output). The newest page is always
 * live; the read side asks for one more page at a time (older, newer, or around a time).
 * `refreshFrom` re-fetches the stored page that ends there, without blocking or failing the screen.
 * Only `complete` results are written, each with the span it confirms.
 */
export function useChannelSync(
  channelId: string | null,
  request: SyncRequest | null,
  refreshFrom: number | null,
): SyncStatus {
  const state = useChatDb();
  const db = state.status === 'ready' ? state.db : null;
  const { off, retry } = useRetryPause();
  const [write] = useState(createSyncWriter);
  const [latestDone, setLatestDone] = useState(false);
  const answered = useRef(new Set<string>()); // pages that already had their first complete answer
  const [done, setDone] = useState<{ older: number | null; newer: number | null }>({
    older: null,
    newer: null,
  });
  const id = channelId ?? '';
  const live = db !== null && channelId !== null && !off;
  const pages = pagesOf(request);
  const refresh =
    refreshFrom !== null && !refreshed.get(`c:${id}`)?.has(refreshFrom) ? refreshFrom : null;

  const [latest, latestDetails] = useQuery(
    queries.channelLatestMultipleConversationsV3({
      channelId: id,
      isMember: true,
      limit: LATEST_LIMIT,
    }),
    { enabled: live },
  );
  const [older, olderDetails] = useQuery(
    queries.channelConversationsPaginatedV3({
      channelId: id,
      isMember: true,
      limit: PAGE_LIMIT,
      start: { createdAt: pages.older ?? 0 },
      direction: 'forward',
    }),
    { enabled: live && pages.older !== null },
  );
  const [newer, newerDetails] = useQuery(
    queries.channelConversationsPaginatedV3({
      channelId: id,
      isMember: true,
      limit: PAGE_LIMIT,
      start: { createdAt: pages.newer ?? 0 },
      direction: 'backward',
    }),
    { enabled: live && pages.newer !== null },
  );
  const [stale, staleDetails] = useQuery(
    queries.channelConversationsPaginatedV3({
      channelId: id,
      isMember: true,
      limit: PAGE_LIMIT,
      start: { createdAt: refresh ?? 0 },
      direction: 'forward',
    }),
    { enabled: live && refresh !== null },
  );

  const sync = (
    kind: PageKind,
    rows: readonly Row[],
    complete: boolean,
    from: number | null,
    mark: () => void,
    via: PageKind | 'refresh' = kind,
  ): void => {
    if (!db || !channelId || !complete) return;
    const at = rows.map(r => r.createdAt);
    if (!fitsPage(kind, from ?? 0, at)) return;
    const limit = kind === 'latest' ? LATEST_LIMIT : PAGE_LIMIT;
    const key = `${via}:${from ?? ''}`;
    const span = confirmedSpan(kind, at, limit, from ?? 0, Date.now(), !answered.current.has(key));
    answered.current.add(key);
    submitWrite(write, db, `c:${channelId}`, via, rows, span, mark);
  };

  useEffect(
    () =>
      sync('latest', latest, live && latestDetails.type === 'complete', null, () =>
        setLatestDone(true),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs per Zero emission
    [db, latest, latestDetails.type, live],
  );
  useEffect(
    () => {
      const from = pages.older;
      sync('older', older, from !== null && live && olderDetails.type === 'complete', from, () =>
        setDone(d => ({ ...d, older: from })),
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs per Zero emission
    [db, older, olderDetails.type, pages.older, live],
  );
  useEffect(
    () => {
      const from = pages.newer;
      sync('newer', newer, from !== null && live && newerDetails.type === 'complete', from, () =>
        setDone(d => ({ ...d, newer: from })),
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs per Zero emission
    [db, newer, newerDetails.type, pages.newer, live],
  );
  // A refreshed page is an older page written under its own queue key.
  useEffect(
    () => {
      const from = refresh;
      sync(
        'older',
        stale,
        from !== null && live && staleDetails.type === 'complete',
        from,
        () => {
          if (from === null) return;
          const set = refreshed.get(`c:${id}`) ?? new Set<number>();
          refreshed.set(`c:${id}`, set.add(from));
        },
        'refresh',
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs per Zero emission
    [db, stale, staleDetails.type, refresh, live],
  );

  const active = [
    errorOf(latestDetails),
    pages.older !== null ? errorOf(olderDetails) : null,
    pages.newer !== null ? errorOf(newerDetails) : null,
  ];
  return {
    latestDone,
    pageDone:
      (pages.older === null || done.older === pages.older) &&
      (pages.newer === null || done.newer === pages.newer),
    error: active.find(e => e !== null) ?? null,
    retry,
  };
}
