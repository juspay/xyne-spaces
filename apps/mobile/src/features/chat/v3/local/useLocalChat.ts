import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useConnectionState } from '@rocicorp/zero/react';
import {
  buildPendingChannelConversation,
  buildPendingThreadMessage,
  usePendingForChannel,
  usePendingForThread,
  type PendingMessage,
} from '@xyne/shared/messages';

import { conversationRefFor } from '../data/conversationRef';
import type { Conversation, ConversationWindow } from '../data/conversationWindow';
import { windowContainsTarget, type TargetableRow } from '../data/windowContainsTarget';
import type { OpenIntent } from '../intent/openIntent.types';
import { hasUnreadBoundary } from '../intent/resolvedLocation';
import type { LandingTarget } from '../machine/openState';
import { hasBoundaryCoverage } from '../model/unreadLanding';
import { useChatDb } from './chatDb';
import { useEnsureChatDb } from './useOpenChatDbAtStartup';
import { localMessageCreatedAt } from './lookup';
import { markOpen } from './perf/timeline';
import { useOutboxForScope } from './outbox/useUnsent';
import { readIsNewest, readReachedStart, reuseIfSame, type Cursor, type Page } from './read';
import { scopeKey, scopeVersion, subscribeScope } from './scope';
import { useChannelSync } from './sync/useChannelSync';
import { useThreadSync } from './sync/useThreadSync';
import { requestKey, type SyncRequest } from './sync/requests';
import {
  TAIL,
  cursorOf,
  floorToPin,
  followsNewest,
  isSameRange,
  isWindowLive,
  needsRowsPastBoundary,
  newerStep,
  olderStep,
  planFor,
  readWindow,
  takeNewUnsent,
  withPending,
  withThreadRoot,
  type Range,
} from './windowModel';

type View = {
  planKey: string;
  range: Range | null;
  request: SyncRequest | null;
};

const NO_PAGE: Page = { rows: [], gapBefore: true, gapAfter: true };

/**
 * The window a chat screen shows, read from SQLite only. Sync (Zero → SQLite)
 * runs beside it; this hook re-reads when sync writes and asks it for a page
 * when the window ends at a gap.
 */
export function useLocalChat(intent: OpenIntent, target: LandingTarget): ConversationWindow {
  const ref = conversationRefFor(intent);
  const scope = scopeKey(ref);
  const isThread = ref.kind === 'thread';
  useEnsureChatDb();
  const state = useChatDb();
  const db = state.status === 'ready' ? state.db : null;
  const version = useSyncExternalStore(
    useCallback(l => subscribeScope(scope, l), [scope]),
    () => scopeVersion(scope),
  );

  const isAnchor = target.kind === 'anchor';
  const anchorAt = target.kind === 'anchor' ? target.createdAt : 0;
  // From the hint, not the target: an unread open that settles on the newest message must keep its window.
  const boundaryAt =
    isAnchor || !hasUnreadBoundary(intent.hint) ? undefined : intent.hint.unreadBoundaryAt;
  const online = useConnectionState().name === 'connected';
  // An unread landing that is still undecided when Zero connects is planned again, online (its
  // boundary rows are then fetched); once decided, the plan is frozen.
  const replan = useRef<string | null>(null);
  const awaitsPlacement = target.kind === 'unread' && target.placement === 'pending';
  const replanKey = `${scope}:${boundaryAt ?? 0}`;
  if (online && awaitsPlacement) replan.current = replanKey;
  const isReplanned = replan.current === replanKey;
  // Frozen per open and target: rows that sync adds later, or a reconnect, must not move the landing.
  const openPlan = useMemo(
    () =>
      db
        ? planFor(db, scope, {
            anchorAt: isAnchor ? anchorAt || localMessageCreatedAt(intent) : 0,
            boundaryAt,
            online: online || isReplanned,
          })
        : TAIL,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [db, scope, isAnchor, anchorAt, boundaryAt, isReplanned],
  );
  // A send from a window that does not follow the newest moves the view to the tail, so the
  // unsent message shows at once (set below, while that send's row is read).
  const openKey = `${scope}:${openPlan.kind === 'around' ? `around:${openPlan.at}` : 'tail'}`;
  const [tailedKey, setTailedKey] = useState<string | null>(null);
  const tailed = tailedKey === openKey;
  const plan = tailed ? TAIL : openPlan;
  const planKey = plan.kind === 'around' ? `around:${plan.at}` : 'tail';
  const [stored, setView] = useState<View>({ planKey, range: null, request: null });
  const view = stored.planKey === planKey ? stored : { planKey, range: null, request: null };
  // The oldest row of the live tail window, kept while new messages come in (set below).
  const floorKey = `${scope}:${planKey}`;
  const [floorState, setFloor] = useState<{ key: string; low: Cursor } | null>(null);
  const floor = floorState?.key === floorKey && !view.range ? floorState.low : null;

  const readMs = useRef(-1);
  const lastPage = useRef<Page>(NO_PAGE);
  const page = useMemo((): Page => {
    if (!db) return NO_PAGE;
    const started = Date.now();
    // A write that left this window as it was must not look like a new one.
    const read = reuseIfSame(lastPage.current, readWindow(db, scope, plan, view.range, floor));
    lastPage.current = read;
    if (readMs.current < 0) readMs.current = Date.now() - started;
    return read;
    // The scope version is the signal that sync wrote.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, scope, plan, view.range, floor, version]);

  const markedOpen = useRef(false);
  useEffect(() => {
    if (!db || markedOpen.current) return;
    markedOpen.current = true;
    markOpen(intent.intentKey, 'local-read', {
      rows: page.rows.length,
      ms: readMs.current,
      scope: ref.kind,
      target: target.kind === 'anchor' ? 'message' : plan.kind === 'around' ? 'unread' : 'tail',
    });
  }, [db, intent.intentKey, page.rows.length, plan.kind, ref.kind, target.kind]);

  // A named message, or the unread boundary, that is not stored yet: fetch the stretch around it.
  const missing =
    !isThread &&
    (target.kind === 'anchor'
      ? !windowContainsTarget(page.rows as TargetableRow[], target)
      : needsRowsPastBoundary(plan, page));
  const aroundAt = missing && plan.kind === 'around' ? plan.at : 0;
  const request: SyncRequest | null =
    view.request ?? (aroundAt > 0 ? { kind: 'around', at: aroundAt } : null);
  // The unread request keeps asking for both its pages: the older one landing must not drop the newer.
  const holdsAround = view.request !== null;
  useEffect(() => {
    if (isAnchor || aroundAt <= 0 || holdsAround) return;
    const held: SyncRequest = { kind: 'around', at: aroundAt };
    setView(current =>
      current.planKey === planKey
        ? { ...current, request: current.request ?? held }
        : { planKey, range: null, request: held },
    );
  }, [aroundAt, holdsAround, isAnchor, planKey]);
  const follows = followsNewest(plan, view.range);
  const lastRow = cursorOf(scope, page.rows[page.rows.length - 1]);
  // An around window that already ends at the newest stored row, with nothing missing after it,
  // is at the bottom: no jump to the latest is offered.
  const endsAtNewest = useMemo(
    () => !follows && !page.gapAfter && !!db && !!lastRow && readIsNewest(db, scope, lastRow),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- lastRow's id and time stand for it
    [db, scope, follows, page.gapAfter, lastRow?.id, lastRow?.createdAt, version],
  );
  const channelSync = useChannelSync(
    isThread ? null : intent.surface.channelId,
    request,
    lastRow ? { high: follows ? null : lastRow.createdAt, rows: page.rows.length } : null,
  );
  const threadSync = useThreadSync(
    intent.surface.kind === 'channel'
      ? null
      : { channelId: intent.surface.channelId, threadId: intent.surface.threadId },
  );
  const sync = isThread ? threadSync : channelSync;
  // Scrolling must not replace the around request before its rows arrive. Offline it cannot
  // arrive, so stored history stays scrollable.
  const aroundPending = online && request?.kind === 'around' && !sync.pageDone;
  const latest = useRef({ db, page, view, plan, planKey, aroundPending });
  latest.current = { db, page, view, plan, planKey, aroundPending };

  const first = cursorOf(scope, page.rows[0]);
  const hasReachedStart = useMemo(
    () => (db ? readReachedStart(db, scope, first) : false),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [db, scope, first?.id, first?.createdAt, version],
  );

  const extend = useCallback(
    (step: typeof olderStep): void => {
      const {
        db: d,
        page: p,
        view: v,
        plan: pl,
        planKey: key,
        aroundPending: wait,
      } = latest.current;
      const next = d && !wait ? step(d, scope, pl, v.range, p) : null;
      if (!next) return;
      const request = next.request ?? v.request;
      if (isSameRange(next.range, v.range) && requestKey(request) === requestKey(v.request)) return;
      setView({ planKey: key, range: next.range, request });
    },
    [scope],
  );
  const loadOlder = useCallback(() => extend(olderStep), [extend]);
  const loadNewer = useCallback(() => extend(newerStep), [extend]);

  const pendingChannel = usePendingForChannel(isThread ? '' : intent.surface.channelId);
  const pendingThread = usePendingForThread(
    intent.surface.kind === 'channel' ? '' : intent.surface.threadId,
  );
  // The outbox, plus shared's store for a message sent while the outbox could not store it.
  const outbox = useOutboxForScope(scope);
  // Messages unsent when the screen opened do not move the view; ones sent after do. Seeded
  // once the database is read, so the outbox of an earlier run does not count as a send.
  const knownUnsent = useRef<{ scope: string; ids: Set<string> } | null>(null);
  const unsentIds = [...outbox, ...(isThread ? pendingThread : pendingChannel)].map(
    p => p.messageId,
  );
  const unsentKey = unsentIds.join();
  // Before paint, so the window never shows the old view with the new message missing.
  useLayoutEffect(() => {
    if (!db) return;
    if (knownUnsent.current?.scope !== scope) {
      knownUnsent.current = { scope, ids: new Set(unsentIds) };
      return;
    }
    const sent = takeNewUnsent(knownUnsent.current.ids, unsentIds);
    if (sent.length > 0 && !follows) setTailedKey(openKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- unsentKey stands for unsentIds
  }, [db, scope, unsentKey, follows, openKey]);
  const threadId = intent.surface.kind === 'channel' ? '' : intent.surface.threadId;
  const rows = useMemo(
    () =>
      db && isThread
        ? withThreadRoot(db, intent.surface.channelId, threadId, page.rows)
        : page.rows,
    [db, isThread, intent.surface.channelId, threadId, page.rows],
  );
  const conversations = useMemo(() => {
    const unsent: readonly PendingMessage[] = follows
      ? [...outbox, ...(isThread ? pendingThread : pendingChannel)]
      : [];
    return isThread
      ? withPending(rows as Conversation[], unsent, 'messageId', buildPendingThreadMessage as never)
      : withPending(
          page.rows as Conversation[],
          unsent,
          'initialMessageId',
          buildPendingChannelConversation as never,
        );
  }, [isThread, rows, page.rows, outbox, pendingChannel, pendingThread, follows]);

  // Offline a thread shows what is stored (its root, replies, my unsent ones), or loads while
  // nothing is, its composer usable (a reply is queued): the failed ask for it is not a failed open.
  const composesOffline = isThread && !online;
  const syncError = composesOffline ? null : sync.error;
  const initialLoadError =
    syncError ?? (state.status === 'error' ? 'Local chat storage is unavailable' : null);
  const isInitialLoadComplete = conversations.length > 0 || hasReachedStart || sync.latestDone;
  // A tailed window no longer lands on the boundary, so it needs no coverage of it.
  const liveBoundary = tailed ? undefined : boundaryAt;
  const isLive = isWindowLive(
    sync.latestDone && sync.pageDone,
    plan,
    liveBoundary,
    hasBoundaryCoverage(page.rows as { createdAt?: number }[], liveBoundary ?? 0, hasReachedStart),
  );
  // Once live, the tail window grows from its oldest row instead of sliding: a row leaving the
  // top of the list on each new message can throw the list's scroll position.
  const pin =
    !isThread && isLive && plan.kind === 'tail' && !view.range ? floorToPin(floor, first) : null;
  useEffect(() => {
    if (pin) setFloor({ key: floorKey, low: pin });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pin's id and time stand for it
  }, [floorKey, pin?.id, pin?.createdAt]);
  const { retry: retrySync } = sync;
  const showNewest = useCallback((): void => setTailedKey(openKey), [openKey]);
  return useMemo(
    () => ({
      conversations,
      isInitialLoadComplete,
      isLive,
      hasReachedStart,
      atNewest: follows || endsAtNewest,
      showNewest,
      initialLoadError,
      composesOffline,
      loadOlder,
      loadNewer,
      retry: retrySync,
    }),
    [
      conversations,
      isInitialLoadComplete,
      isLive,
      hasReachedStart,
      follows,
      endsAtNewest,
      showNewest,
      initialLoadError,
      composesOffline,
      loadOlder,
      loadNewer,
      retrySync,
    ],
  );
}
