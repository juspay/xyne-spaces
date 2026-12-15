import { useCallback, useEffect, useRef, useState } from 'react';
import { queries } from '@xyne/shared/zero/queries';
import { useChatV3OnMount } from '@/src/features/chat/v3/flag';
import {
  storeThreadsPage,
  useStoredThreads,
  type ThreadsPage,
} from '@/src/features/chat/v3/local/directory/threads';
import type { ThreadListRow } from '@/src/features/chat/v3/local/directory/store';
import { useZero } from '@/src/hooks/useZero';
import { useReportListOpen } from '@/src/observability/logging/hooks/lists/useReportListOpen';
import { isLiveAnswer, walksOn } from '@/src/utils/localLists';
import {
  readThreadsSnapshot,
  persistThreadsSnapshot,
  type ConversationParticipantRow,
  type ThreadCursor,
} from '@/src/utils/threadsSnapshotCache';
import { useCachedQuery } from './useCachedQuery';

const PAGE_SIZE = 20;

export type ThreadsScreenModel = {
  rows: ConversationParticipantRow[];
  loadMore: () => Promise<void>;
  hasMore: boolean;
  isLoading: boolean;
};

function mergeRows(
  existing: ConversationParticipantRow[],
  incoming: ConversationParticipantRow[],
): ConversationParticipantRow[] {
  const map = new Map<string, ConversationParticipantRow>();
  for (const row of existing) map.set(row.id, row);
  for (const row of incoming) {
    const prev = map.get(row.id);
    if (!prev || (row.lastReplyAt ?? 0) >= (prev.lastReplyAt ?? 0)) {
      map.set(row.id, row);
    }
  }
  return Array.from(map.values()).sort((a, b) => (b.lastReplyAt ?? 0) - (a.lastReplyAt ?? 0));
}

/**
 * The Threads list's model. Under Chat V3 (read once per mount) its rows are the ones stored in
 * SQLite once it holds any (painted at once, offline too), and every page Zero gives it is written
 * there. With V3 off it is the V2 model as it was, plus the `lotus_list_open` baseline.
 */
export function useAllThreadsScreenModel(
  userId: string,
  workspaceId?: string | null,
): ThreadsScreenModel {
  const zero = useZero();
  const isV3 = useChatV3OnMount();
  const stored = useStoredThreads(isV3, { userId, workspaceId });
  const storedRef = useRef(stored);
  storedRef.current = stored;
  const storePage = useCallback(
    (page: readonly ThreadListRow[], info: ThreadsPage): void => {
      if (isV3 && userId && workspaceId) storeThreadsPage({ userId, workspaceId }, page, info);
    },
    [isV3, userId, workspaceId],
  );

  const [rows, setRows] = useState<ConversationParticipantRow[]>(() => {
    const s = readThreadsSnapshot(userId);
    return s?.rows ?? [];
  });
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  const [nextCursor, setNextCursor] = useState<ThreadCursor | null>(() => {
    const s = readThreadsSnapshot(userId);
    return s?.nextCursor ?? null;
  });

  const [hasMore, setHasMore] = useState<boolean>(() => {
    const s = readThreadsSnapshot(userId);
    return s ? s.hasMore : true;
  });

  // Show loading spinner only on cold start (no snapshot on-device)
  const [isLoading, setIsLoading] = useState(() => {
    const s = readThreadsSnapshot(userId);
    return !s || s.rows.length === 0;
  });

  // Tracks whether Zero's first page has settled at least once.
  // Prevents the live query from overwriting cursor/hasMore while user is paginating.
  const firstPageSettledRef = useRef(rows.length > 0);
  const isLoadingMoreRef = useRef(false);

  // Live first-page Zero subscription.
  const [liveRows, liveDetails, liveMeta] = useCachedQuery(
    queries.userConversationsPaginatedV2({ userId, limit: PAGE_SIZE, start: null }),
    { enabled: !!userId, ...(isV3 && { includeMeta: true }) },
  );

  // Chat V3: every settled first page is stored, even while a load-more runs.
  const liveIsServer = isLiveAnswer(liveMeta);
  useEffect(() => {
    if (!isV3 || !liveRows || liveDetails.type !== 'complete') return;
    const complete = liveRows.length < PAGE_SIZE;
    storePage(liveRows, { isLive: liveIsServer, start: null, complete });
  }, [isV3, liveRows, liveDetails.type, liveIsServer, storePage]);

  useEffect(() => {
    // While loadMore is in flight, only merge — don't touch cursor or hasMore.
    if (isLoadingMoreRef.current) return;
    if (!liveRows) return;

    // Zero's useQuery returns [] with type 'unknown' before the server sync
    // completes. Treating that as "no data" would prematurely clear isLoading
    // and flash "No threads yet". Only settle once Zero confirms type='complete'.
    if (liveDetails.type !== 'complete') return;

    if (liveRows.length === 0) {
      if (!firstPageSettledRef.current) {
        firstPageSettledRef.current = true;
        setIsLoading(false);
        setHasMore(false);
      }
      return;
    }

    const casted = liveRows as unknown as ConversationParticipantRow[];
    setRows(prev => mergeRows(prev, casted));

    if (!firstPageSettledRef.current) {
      firstPageSettledRef.current = true;
      setIsLoading(false);

      const last = casted[casted.length - 1]!;
      const cursor: ThreadCursor | null =
        liveRows.length >= PAGE_SIZE && last.lastReplyAt != null
          ? { lastReplyAt: last.lastReplyAt, id: last.id }
          : null;

      setNextCursor(cursor);
      setHasMore(liveRows.length >= PAGE_SIZE);
      persistThreadsSnapshot(userId, casted, cursor, liveRows.length >= PAGE_SIZE);
    }
  }, [liveRows, liveDetails, userId]);

  const loadMore = useCallback(async () => {
    if (!hasMore || !nextCursor || !userId || isLoadingMoreRef.current) return;

    isLoadingMoreRef.current = true;
    try {
      // Chat V3 asks the server (a page it stores must be its answer) and, with the stored rows on
      // screen, walks on until a page brings one not shown, a few pages at most.
      const fetchPage = async (start: ThreadCursor): Promise<ConversationParticipantRow[]> => {
        const query = queries.userConversationsPaginatedV2({ userId, limit: PAGE_SIZE, start });
        const page = await (isV3 ? zero.run(query, { type: 'complete' }) : zero.run(query));
        storePage(page, { isLive: true, start, complete: page.length < PAGE_SIZE });
        return page as unknown as ConversationParticipantRow[];
      };
      let lastPage = await fetchPage(nextCursor);
      let result = lastPage;
      const onScreen = isV3 ? [...rowsRef.current, ...(storedRef.current ?? [])] : null;
      const shown = onScreen && new Set(onScreen.map(r => r.id));
      for (let fetched = 1; shown; fetched += 1) {
        const tail = lastPage[lastPage.length - 1];
        const walk = {
          fetched,
          broughtNew: lastPage.some(r => !shown.has(r.id)),
          atEnd: lastPage.length < PAGE_SIZE,
          capped: (storedRef.current?.length ?? 0) > 0,
        };
        if (tail?.lastReplyAt == null || !walksOn(walk)) break;
        lastPage = await fetchPage({ lastReplyAt: tail.lastReplyAt, id: tail.id });
        result = [...result, ...lastPage];
      }

      if (result.length === 0) {
        setHasMore(false);
        setNextCursor(null);
        return;
      }

      const last = result[result.length - 1]!;
      const moreAvailable = lastPage.length >= PAGE_SIZE;
      const newCursor: ThreadCursor | null =
        moreAvailable && last.lastReplyAt != null
          ? { lastReplyAt: last.lastReplyAt, id: last.id }
          : null;

      setRows(prev => {
        const merged = mergeRows(prev, result);
        persistThreadsSnapshot(userId, merged, newCursor, moreAvailable);
        return merged;
      });
      setNextCursor(newCursor);
      setHasMore(moreAvailable);
    } catch (error) {
      console.warn('[useThreadsScreenModel] loadMore failed', error);
    } finally {
      isLoadingMoreRef.current = false;
    }
  }, [hasMore, nextCursor, userId, zero, isV3, storePage]);

  // Chat V3 shows the stored list once it holds rows; before that (a first run, or the database not
  // open) Zero's rows, as with V3 off.
  const fromLocal = !!stored && stored.length > 0;
  const shownRows = fromLocal ? (stored as unknown as ConversationParticipantRow[]) : rows;
  useReportListOpen('threads', fromLocal ? 'local' : 'zero', shownRows.length);

  return { rows: shownRows, loadMore, hasMore, isLoading: isLoading && !fromLocal };
}
