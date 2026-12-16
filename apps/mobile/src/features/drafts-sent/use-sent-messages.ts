import { useCallback, useEffect, useRef, useState } from 'react';

import { useAuthContextValues } from '@/src/contexts/AuthContext';
import { useChatV3OnMount } from '@/src/features/chat/v3/flag';
import { useStoredSent } from '@/src/features/chat/v3/local/directory/drafts';
import {
  pagedKeyOf,
  storeQueryPage,
  type PagedSpec,
} from '@/src/features/chat/v3/local/directory/queryRows';
import { useCachedQuery } from '@/src/hooks/useCachedQuery';
import { useZero } from '@/src/hooks/useZero';
import { useReportListOpen } from '@/src/observability/logging/hooks/lists/useReportListOpen';
import { isLiveAnswer, walksOn } from '@/src/utils/localLists';
import { queries } from '@/src/zero/queries';

import { SENT_PAGE_SIZE, type SentMessageRow } from './drafts-sent-utils';

export type SentMessagesModel = {
  rows: SentMessageRow[];
  loadMore: () => Promise<void>;
  hasMore: boolean;
  isLoading: boolean;
  isLoadingMore: boolean;
};

type SentCursor = { messageId: string; createdAt: number };

const mergeSent = (existing: SentMessageRow[], incoming: SentMessageRow[]): SentMessageRow[] => {
  const map = new Map<string, SentMessageRow>();
  for (const row of existing) map.set(row.messageId, row);
  for (const row of incoming) map.set(row.messageId, row);
  return Array.from(map.values()).sort((a, b) => {
    const created = b.createdAt - a.createdAt;
    if (created !== 0) return created;
    return b.messageId.localeCompare(a.messageId);
  });
};

const oldestCursor = (rows: readonly SentMessageRow[]): SentCursor | null => {
  const last = rows[rows.length - 1];
  if (!last) return null;
  return { messageId: last.messageId, createdAt: last.createdAt };
};

const cursorKey = (cursor: SentCursor): string =>
  JSON.stringify({ messageId: cursor.messageId, createdAt: cursor.createdAt });

const SENT_SPEC: PagedSpec<SentMessageRow> = { idOf: r => r.messageId, atOf: r => r.createdAt };

/**
 * The Sent list's model. Under Chat V3 (read once per mount) its rows are the ones stored in
 * SQLite once it holds any (painted at once, offline too), and every page Zero gives it is written
 * there. With V3 off it is the V2 model as it was, plus the `lotus_list_open` baseline.
 */
export function useSentMessages(enabled: boolean): SentMessagesModel {
  const zero = useZero();
  const { userID: userId, workspaceId } = useAuthContextValues();
  const isV3 = useChatV3OnMount() && enabled;
  const firstPage = queries.userSentMessagesPaginated({ limit: SENT_PAGE_SIZE, start: null });
  const stored = useStoredSent(isV3, { userId, workspaceId }, firstPage);
  const storedRef = useRef(stored);
  storedRef.current = stored;
  const queryKey = pagedKeyOf(firstPage);
  const storePage = useCallback(
    (page: readonly SentMessageRow[], start: SentCursor | null, isLive: boolean): void => {
      if (!isV3 || !userId || !workspaceId) return;
      const from = start && { at: start.createdAt, id: start.messageId };
      const info = { isLive, start: from, complete: page.length < SENT_PAGE_SIZE };
      storeQueryPage({ userId, workspaceId }, queryKey, page, SENT_SPEC, info);
    },
    [isV3, queryKey, userId, workspaceId],
  );
  const [rows, setRows] = useState<SentMessageRow[]>([]);
  const [hasMore, setHasMore] = useState(true);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const rowsRef = useRef<SentMessageRow[]>([]);
  const nextCursorRef = useRef<SentCursor | null>(null);
  const pendingCursorKeyRef = useRef<string | null>(null);
  const firstPageSettledRef = useRef(false);
  const isLoadingMoreRef = useRef(false);
  // Once loadMore advances past page 1, live first-page emissions must not
  // regress nextCursor/hasMore — that re-crawls already-loaded pages.
  const hasPaginatedRef = useRef(false);

  const [liveRows, liveDetails, liveMeta] = useCachedQuery(firstPage, {
    enabled,
    ...(isV3 && { includeMeta: true }),
  });

  // Chat V3: every settled first page is stored, even while a load-more runs.
  const liveIsServer = isLiveAnswer(liveMeta);
  useEffect(() => {
    if (!isV3 || !liveRows || liveDetails.type !== 'complete') return;
    storePage(liveRows as SentMessageRow[], null, liveIsServer);
  }, [isV3, liveRows, liveDetails.type, liveIsServer, storePage]);

  useEffect(() => {
    if (!enabled || isLoadingMoreRef.current || !liveRows) return;
    if (liveDetails.type !== 'complete') return;

    const page = liveRows as SentMessageRow[];
    const next = mergeSent(rowsRef.current, page);
    rowsRef.current = next;
    setRows(next);
    firstPageSettledRef.current = true;
    setIsLoading(false);

    if (hasPaginatedRef.current) return;

    const more = page.length >= SENT_PAGE_SIZE;
    const cursor = more ? oldestCursor(next) : null;
    nextCursorRef.current = cursor;
    setHasMore(more && cursor !== null);
  }, [enabled, liveDetails, liveRows]);

  const loadMore = useCallback(async (): Promise<void> => {
    const cursor = nextCursorRef.current;
    if (!enabled || !hasMore || !cursor || isLoadingMoreRef.current) return;

    const requestKey = cursorKey(cursor);
    if (pendingCursorKeyRef.current === requestKey) return;
    pendingCursorKeyRef.current = requestKey;

    isLoadingMoreRef.current = true;
    setIsLoadingMore(true);
    try {
      const fetchPage = async (start: SentCursor): Promise<SentMessageRow[]> => {
        const page = (await zero.run(
          queries.userSentMessagesPaginated({
            limit: SENT_PAGE_SIZE,
            start,
          }),
          { type: 'complete' },
        )) as SentMessageRow[];
        storePage(page, start, true);
        return page;
      };
      // Chat V3, with the stored rows on screen, walks on until a page brings one not shown, a
      // few pages at most.
      let lastPage = await fetchPage(cursor);
      let result = lastPage;
      const onScreen = isV3 ? [...rowsRef.current, ...(storedRef.current ?? [])] : null;
      const shown = onScreen && new Set(onScreen.map(r => r.messageId));
      for (let fetched = 1; shown; fetched += 1) {
        const tail = oldestCursor(lastPage);
        const walk = {
          fetched,
          broughtNew: lastPage.some(r => !shown.has(r.messageId)),
          atEnd: lastPage.length < SENT_PAGE_SIZE,
          capped: (storedRef.current?.length ?? 0) > 0,
        };
        if (!tail || !walksOn(walk)) break;
        lastPage = await fetchPage(tail);
        result = [...result, ...lastPage];
      }

      if (result.length === 0) {
        setHasMore(false);
        nextCursorRef.current = null;
        return;
      }

      hasPaginatedRef.current = true;
      const next = mergeSent(rowsRef.current, result);
      rowsRef.current = next;
      setRows(next);

      const more = lastPage.length >= SENT_PAGE_SIZE;
      const nextCursor = more ? oldestCursor(next) : null;
      nextCursorRef.current = nextCursor;
      setHasMore(more && nextCursor !== null);
    } catch (error) {
      console.warn('[useSentMessages] loadMore failed', error);
      pendingCursorKeyRef.current = null;
    } finally {
      isLoadingMoreRef.current = false;
      setIsLoadingMore(false);
    }
  }, [enabled, hasMore, isV3, storePage, zero]);

  // Chat V3 shows the stored list once it holds rows; before that (a first run, or the database not
  // open) Zero's rows, as with V3 off.
  const fromLocal = !!stored && stored.length > 0;
  const shownRows = fromLocal ? (stored as SentMessageRow[]) : rows;
  useReportListOpen('sent', fromLocal ? 'local' : 'zero', shownRows.length);

  return {
    rows: shownRows,
    loadMore,
    hasMore,
    isLoading: enabled && isLoading && !firstPageSettledRef.current && !fromLocal,
    isLoadingMore,
  };
}
