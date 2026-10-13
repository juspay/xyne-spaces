import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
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
import type { LandingTarget } from '../machine/openState';
import { useChatDb } from './chatDb';
import { useEnsureChatDb } from './useOpenChatDbAtStartup';
import { localMessageCreatedAt } from './lookup';
import { markOpen } from './perf/timeline';
import { readHasItem, readReachedStart, type Page } from './read';
import { scopeKey, scopeVersion, subscribeScope } from './scope';
import { useChannelSync } from './sync/useChannelSync';
import { useThreadSync } from './sync/useThreadSync';
import { requestKey, type SyncRequest } from './sync/requests';
import {
  CONFIRM_MS,
  TAIL,
  cursorOf,
  followsNewest,
  holdSent,
  initialRefresh,
  isSameRange,
  newerStep,
  olderStep,
  planFor,
  readWindow,
  withPending,
  type Held,
  type Range,
} from './windowModel';

type View = {
  planKey: string;
  range: Range | null;
  request: SyncRequest | null;
  refresh: number | null;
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

  const anchorAt = target.kind === 'anchor' ? target.createdAt : 0;
  const boundaryAt = target.kind === 'tail' ? intent.hint.unreadBoundaryAt : undefined;
  // Frozen per open and target: rows that sync adds later must not move the landing.
  const plan = useMemo(
    () =>
      db
        ? planFor(db, scope, {
            anchorAt: target.kind === 'anchor' ? anchorAt || localMessageCreatedAt(intent) : 0,
            boundaryAt,
          })
        : TAIL,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [db, scope, target.kind, anchorAt, boundaryAt],
  );
  const planKey = plan.kind === 'around' ? `around:${plan.at}` : 'tail';
  const [stored, setView] = useState<View>({ planKey, range: null, request: null, refresh: null });
  const view =
    stored.planKey === planKey ? stored : { planKey, range: null, request: null, refresh: null };

  const [expiry, setExpiry] = useState(0);
  const readMs = useRef(-1);
  const page = useMemo((): Page => {
    if (!db) return NO_PAGE;
    const started = Date.now();
    const read = readWindow(db, scope, plan, view.range);
    if (readMs.current < 0) readMs.current = Date.now() - started;
    return read;
    // The scope version is the signal that sync wrote.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, scope, plan, view.range, version]);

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

  // A named message that is not stored yet: fetch the stretch around it.
  const missingAnchor =
    !isThread &&
    target.kind === 'anchor' &&
    !windowContainsTarget(page.rows as TargetableRow[], target);
  const aroundAt = missingAnchor && plan.kind === 'around' ? plan.at : 0;
  const request: SyncRequest | null =
    view.request ?? (aroundAt > 0 ? { kind: 'around', at: aroundAt } : null);
  const refreshFrom = isThread
    ? null
    : (view.refresh ?? initialRefresh(scope, plan, view.range, page));
  const channelSync = useChannelSync(
    isThread ? null : intent.surface.channelId,
    request,
    refreshFrom,
  );
  const threadSync = useThreadSync(
    intent.surface.kind === 'channel'
      ? null
      : { channelId: intent.surface.channelId, threadId: intent.surface.threadId },
  );
  const sync = isThread ? threadSync : channelSync;
  // Scrolling must not replace the around request before its rows arrive.
  const aroundPending = request?.kind === 'around' && !sync.pageDone;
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
      setView({ planKey: key, range: next.range, request, refresh: next.refresh ?? v.refresh });
    },
    [scope],
  );
  const loadOlder = useCallback(() => extend(olderStep), [extend]);
  const loadNewer = useCallback(() => extend(newerStep), [extend]);

  const pendingChannel = usePendingForChannel(isThread ? '' : intent.surface.channelId);
  const pendingThread = usePendingForThread(
    intent.surface.kind === 'channel' ? '' : intent.surface.threadId,
  );
  // Sent messages stay shown until their stored row exists (see holdSent).
  const heldRef = useRef<Held<PendingMessage>>(new Map());
  const pendingNow: readonly PendingMessage[] = isThread ? pendingThread : pendingChannel;
  const confirming = useMemo(() => {
    const idOfStored = (p: PendingMessage): string => (isThread ? p.messageId : p.conversationId);
    const r = holdSent(
      heldRef.current,
      pendingNow,
      p => !!db && readHasItem(db, scope, idOfStored(p)),
      Date.now(),
    );
    heldRef.current = r.held;
    return r.confirming;
    // The scope version is the signal that a stored row may have arrived.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, isThread, pendingNow, scope, version, expiry]);
  const held = confirming.length > 0;
  useEffect(() => {
    if (!held) return;
    const timer = setTimeout(() => setExpiry(n => n + 1), CONFIRM_MS);
    return (): void => clearTimeout(timer);
  }, [held, version]);

  const follows = followsNewest(plan, view.range);
  const conversations = useMemo(() => {
    const unsent = follows ? [...pendingNow, ...confirming] : [];
    return isThread
      ? withPending(
          page.rows as Conversation[],
          unsent,
          'messageId',
          buildPendingThreadMessage as never,
        )
      : withPending(
          page.rows as Conversation[],
          unsent,
          'initialMessageId',
          buildPendingChannelConversation as never,
        );
  }, [isThread, page.rows, pendingNow, confirming, follows]);

  const initialLoadError =
    sync.error ?? (state.status === 'error' ? 'Local chat storage is unavailable' : null);
  const isInitialLoadComplete = conversations.length > 0 || hasReachedStart || sync.latestDone;
  const { retry: retrySync } = sync;
  return useMemo(
    () => ({
      conversations,
      isInitialLoadComplete,
      hasReachedStart,
      initialLoadError,
      loadOlder,
      loadNewer,
      retry: retrySync,
    }),
    [
      conversations,
      isInitialLoadComplete,
      hasReachedStart,
      initialLoadError,
      loadOlder,
      loadNewer,
      retrySync,
    ],
  );
}
