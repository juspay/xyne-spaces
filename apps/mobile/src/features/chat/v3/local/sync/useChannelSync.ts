import { useEffect, useRef, useState } from 'react';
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
import { liveLimit } from '../windowModel';
import { refreshChatWhileSuspect } from './refreshRecent';
import { pagesOf, type SyncRequest } from './requests';
import { fitsPage, confirmedSpan, LATEST_LIMIT, PAGE_LIMIT, type PageKind } from './spans';
import { createSyncWriter, submitWrite } from './syncWriter';
import { errorOf, useAskWhile, useRetryPause, type SyncStatus } from './syncStatus';

type Row = { createdAt: number };

const noop = (): void => undefined;

/** What the window shows: down from `high` (null: from the newest), `rows` rows. */
export type LiveView = { high: number | null; rows: number };

/**
 * Keeps SQLite current for one channel (no UI output). The newest page is always
 * live; the read side asks for one more page at a time (older, newer, or around a time).
 * The `view` is live as well, so an edit, a deletion or a reaction on any row on screen
 * arrives while it is shown; it is one query, re-subscribed only when the window outgrows a
 * step of its limit, and the window is read from at most RANGE_CAP rows.
 * At most four Zero queries are live per open channel: the newest page, the view, and the
 * requested older and newer pages (an `around` request holds both).
 * Only `complete` results are written, each with the span it confirms. While some rows are still
 * decrypting, the query hook returns an earlier snapshot (even another page's) in their place, so
 * the current rows are written instead: a still-encrypted row is not stored and confirms no span.
 * While Zero is suspect (resumed on a connection it has not re-verified) its results may be
 * stale: they only upsert, and the newest page comes from the server instead. So does the HTTP
 * fallback's cached copy, served before its refetch returns when Zero drops: it may predate rows
 * Zero stored since, and a span from it would delete them; the refetched answer is written as
 * usual. Suspicion clearing does not re-run the writes: only a Zero emission after it may confirm
 * a span.
 */
export function useChannelSync(
  channelId: string | null,
  request: SyncRequest | null,
  view: LiveView | null,
): SyncStatus {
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
  const [latestDone, setLatestDone] = useState(false);
  const answered = useRef(new Set<string>()); // pages that already had their first complete answer
  const [done, setDone] = useState<{ older: number | null; newer: number | null }>({
    older: null,
    newer: null,
  });
  const id = channelId ?? '';
  const live = db !== null && channelId !== null && !off;
  const pages = pagesOf(request);
  const olderFrom = pages.older;
  const newerFrom = pages.newer;
  // The newest page already covers a window that follows the newest and is no taller.
  const viewOn = view !== null && (view.high !== null || view.rows > LATEST_LIMIT);
  const viewLimit = liveLimit(view?.rows ?? 0);
  const viewHigh = view?.high ?? null;

  const latestResult = useQuery(
    queries.channelLatestMultipleConversationsV3({
      channelId: id,
      isMember: true,
      limit: LATEST_LIMIT,
    }),
    { enabled: live },
  );
  const [, latestDetails] = latestResult;
  const latest = currentRowsOf(latestResult);
  const latestCached = isCachedFallbackAnswer(latestResult);
  const olderResult = useQuery(
    queries.channelConversationsPaginatedV3({
      channelId: id,
      isMember: true,
      limit: PAGE_LIMIT,
      start: { createdAt: pages.older ?? 0 },
      direction: 'forward',
    }),
    { enabled: live && pages.older !== null },
  );
  const [, olderDetails] = olderResult;
  const older = currentRowsOf(olderResult);
  const olderCached = isCachedFallbackAnswer(olderResult);
  const newerResult = useQuery(
    queries.channelConversationsPaginatedV3({
      channelId: id,
      isMember: true,
      limit: PAGE_LIMIT,
      start: { createdAt: pages.newer ?? 0 },
      direction: 'backward',
    }),
    { enabled: live && pages.newer !== null },
  );
  const [, newerDetails] = newerResult;
  const newer = currentRowsOf(newerResult);
  const newerCached = isCachedFallbackAnswer(newerResult);
  const shownResult = useQuery(
    queries.channelConversationsPaginatedV3({
      channelId: id,
      isMember: true,
      limit: viewLimit,
      start: viewHigh === null ? null : { createdAt: viewHigh },
      direction: 'forward',
    }),
    { enabled: live && viewOn },
  );
  const [, shownDetails] = shownResult;
  const shown = currentRowsOf(shownResult);
  const shownCached = isCachedFallbackAnswer(shownResult);

  const sync = (
    kind: PageKind,
    rows: readonly Row[],
    complete: boolean,
    from: number | null,
    mark: () => void,
    cachedCopy: boolean,
    via: PageKind | 'view' = kind,
    limit = kind === 'latest' ? LATEST_LIMIT : PAGE_LIMIT,
  ): void => {
    if (!db || !channelId || !complete) return;
    const at = rows.map(r => r.createdAt);
    if (!fitsPage(kind, from ?? 0, at)) return;
    const key = `${via}:${from ?? ''}:${limit}`;
    if (suspect || cachedCopy) {
      // The rows are upserted; a requested page, like the newest, waits for the server's answer.
      // A cached copy served while the fallback is not asking (Zero is back, and the handoff
      // still prefers it) has no refetch coming: it settles the page, still without a span.
      const waits = suspect || fallbackEnabled;
      submitWrite(write, db, `c:${channelId}`, via, rows, null, waits ? noop : mark, true);
      return;
    }
    const span = confirmedSpan(kind, at, limit, from ?? 0, Date.now(), !answered.current.has(key));
    answered.current.add(key);
    submitWrite(write, db, `c:${channelId}`, via, rows, span, mark);
  };

  // A suspect Zero cannot say what is newest: ask the server, and let the open wait for it.
  // Only the screen in focus asks; one behind it asks when it regains focus while still suspect.
  const owner = { userId: userId ?? '', workspaceId: workspaceId ?? '' };
  const asking = suspect && focused && live && !!owner.userId && !!owner.workspaceId;
  const askKey = `${id}:${owner.userId}:${owner.workspaceId}:${live}`;
  useAskWhile(asking, askKey, () => {
    const request = queries.channelLatestMultipleConversationsV3({
      channelId: id,
      isMember: true,
      limit: LATEST_LIMIT,
    });
    return refreshChatWhileSuspect(
      owner,
      { kind: 'channel', channelId: id, limit: LATEST_LIMIT },
      async () =>
        (await executeFallbackQueries([{ name: request.query.queryName, args: request.args }]))
          .results[0]?.data,
      () => setLatestDone(true),
    );
  });

  // The same for a requested page: Zero's copy confirms no span while suspect, and an unchanged
  // page is not emitted again once suspicion clears, so the window would never show it.
  useAskWhile(asking, `${askKey}:${olderFrom}:${newerFrom}`, () => {
    const starts = { older: olderFrom, newer: newerFrom };
    const asks = (['older', 'newer'] as const).flatMap(direction => {
      const from = starts[direction];
      if (from === null) return [];
      const request = queries.channelConversationsPaginatedV3({
        channelId: id,
        isMember: true,
        limit: PAGE_LIMIT,
        start: { createdAt: from },
        direction: direction === 'older' ? 'forward' : 'backward',
      });
      return [
        refreshChatWhileSuspect(
          owner,
          { kind: 'page', channelId: id, from, limit: PAGE_LIMIT, direction },
          async () =>
            (await executeFallbackQueries([{ name: request.query.queryName, args: request.args }]))
              .results[0]?.data,
          () => setDone(d => ({ ...d, [direction]: from })),
        ),
      ];
    });
    return (): void => asks.forEach(cancel => cancel());
  });

  useEffect(
    () =>
      sync(
        'latest',
        latest,
        live && latestDetails.type === 'complete',
        null,
        () => setLatestDone(true),
        latestCached,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs per Zero emission, not when suspicion clears
    [db, latest, latestDetails.type, latestCached, fallbackEnabled, live],
  );
  useEffect(
    () => {
      const from = pages.older;
      sync(
        'older',
        older,
        from !== null && live && olderDetails.type === 'complete',
        from,
        () => setDone(d => ({ ...d, older: from })),
        olderCached,
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs per Zero emission, not when suspicion clears
    [db, older, olderDetails.type, olderCached, fallbackEnabled, pages.older, live],
  );
  useEffect(
    () => {
      const from = pages.newer;
      sync(
        'newer',
        newer,
        from !== null && live && newerDetails.type === 'complete',
        from,
        () => setDone(d => ({ ...d, newer: from })),
        newerCached,
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs per Zero emission, not when suspicion clears
    [db, newer, newerDetails.type, newerCached, fallbackEnabled, pages.newer, live],
  );
  // The view is the newest page (it follows the newest) or an older page from its top row.
  useEffect(
    () => {
      sync(
        viewHigh === null ? 'latest' : 'older',
        shown,
        live && viewOn && shownDetails.type === 'complete',
        viewHigh,
        noop,
        shownCached,
        'view',
        viewLimit,
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs per Zero emission, not when suspicion clears
    [db, shown, shownDetails.type, shownCached, fallbackEnabled, viewHigh, viewLimit, viewOn, live],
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
