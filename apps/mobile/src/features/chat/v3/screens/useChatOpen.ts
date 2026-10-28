import { useCallback, useEffect, useReducer, useRef } from 'react';

import { markOpenTransition, useOpenDebug } from '../observability/openDebug';
import { conversationRefFor } from '../data/conversationRef';
import type { ConversationWindow } from '../data/conversationWindow';
import { useDataFacts } from '../data/useDataFacts';
import type { OpenIntent } from '../intent/openIntent.types';
import type { ResolvedLocation } from '../intent/resolvedLocation';
import { landingKeyForLocation } from '../intent/resolvedLocation';
import { useExpandTowardTarget } from '../list/useExpandTowardTarget';
import { reanchorTargetFor, targetFromState } from '../list/landing';
import { classifyOpen, resolvedLocationForOpen } from '../machine/revealPolicy';
import type { OpenAction } from '../machine/openActions';
import { openReducer } from '../machine/openReducer';
import { initFromIntent, type OpenState } from '../machine/openState';
import { isSkeletonVisible } from '../machine/selectors';
import { budgetFor } from '../machine/timeouts';
import { beginOpenCycle, endOpenCycle, type OpenCycle } from '../observability/openCycle';
import { openSink } from '../observability/openSink';
import { reportFailedOpen } from '../observability/openReveal';
import { useOpenWindowTelemetry } from '../observability/useOpenWindowTelemetry';
import {
  createOpenTrace,
  recordOutcome,
  recordTransition,
  shouldSampleOpenTrace,
  type OpenTrace,
} from '../observability/openTrace';
import { noteUserOwnership } from './openOwnership';
import { bumpResolveEpoch } from './resolveRetry';
import { CHAT_OPEN_DEFERRAL_MS, acquireDeferral } from '../scheduling/deferral';
import { startOpen } from '../local/perf/timeline';
import { useLocalChat } from '../local/useLocalChat';
import type { ChatRow } from '../model/chatRow.types';
import { useChatRows } from './useChatRows';
import { useUnreadPlacement } from './useUnreadPlacement';
import type { Result } from '../intent/openIntent.types';
import type { OpenFailure } from '../types/openFailure';

const startTrace = (intent: OpenIntent): OpenTrace =>
  createOpenTrace({
    intentKey: intent.intentKey,
    entry: intent.entry,
    isColdStart: intent.isColdStart,
    raw: intent.raw,
    sampled: shouldSampleOpenTrace({ isDev: __DEV__, isBetaUser: false }),
  });

/**
 * One open: resolve location, then the reducer.
 * Effects only for the machine, one stage timeout, and a teardown token (C4).
 * List subscribe is `useChatOpenWindow`, mounted after `aroundCursorFor` is known.
 */
export const useChatOpen = (
  intent: OpenIntent,
  location: Result<ResolvedLocation, OpenFailure> | null,
): {
  state: OpenState;
  dispatch: (action: OpenAction) => void;
  ref: ReturnType<typeof conversationRefFor>;
  target: ReturnType<typeof classifyOpen>;
} => {
  const started = useRef(false);
  if (!started.current) {
    started.current = true;
    if (__DEV__) startOpen(intent.intentKey, { entry: intent.entry });
  }
  const [state, rawDispatch] = useReducer(openReducer, intent, (initialIntent): OpenState =>
    initFromIntent(initialIntent, Date.now()),
  );
  const locationKeySeen = useRef<string | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const traceRef = useRef<OpenTrace | null>(null);
  if (traceRef.current === null) {
    traceRef.current = startTrace(intent);
  }
  // One cycle per screen: its telemetry events share an id and a clock, and each fires once.
  const cycleRef = useRef<OpenCycle | null>(null);
  if (cycleRef.current === null) {
    cycleRef.current = beginOpenCycle(intent, openSink);
  }

  const dispatch = useCallback((action: OpenAction): void => {
    const previous = stateRef.current;
    if (action.type === 'retry') {
      bumpResolveEpoch(action.intentKey);
    }
    if (action.type === 'userTookOwnership') {
      noteUserOwnership(action.intentKey);
    }
    const next = openReducer(previous, action);
    stateRef.current = next;
    const at = Date.now();
    const current = traceRef.current;
    if (current) {
      let trace = recordTransition(current, previous.status, next.status, action.type, at);
      if (next.status === 'ready' || next.status === 'error' || next.status === 'idle') {
        trace = recordOutcome(
          trace,
          next.status,
          at,
          next.status === 'error' ? next.failure : undefined,
        );
      }
      traceRef.current = trace;
      if (next.status === 'error' && previous.status !== 'error' && cycleRef.current) {
        reportFailedOpen(cycleRef.current, trace);
      }
    }
    const openId = 'intentKey' in action ? action.intentKey : 'unknown';
    markOpenTransition(openId, previous.status, next.status, action.type);
    rawDispatch(action);
  }, []);

  const target = targetFromState(state) ?? classifyOpen(intent);

  useEffect(() => {
    if (state.status === 'idle') {
      dispatch({ type: 'open', intent, now: Date.now(), intentKey: intent.intentKey });
      return;
    }
    if (location !== null && !location.ok) {
      // A resolving timeout only ends an open that is still resolving (Open latest moves past it).
      // A re-anchor that finds nothing (a deleted message) keeps the chat on screen where it is.
      const isReanchor = state.status === 'ready';
      if (!isReanchor && (location.error.reason !== 'timeout' || state.status === 'resolving')) {
        dispatch({ type: 'fail', failure: location.error, intentKey: intent.intentKey });
        return;
      }
    }
    if (state.status === 'resolving') {
      const resolved = resolvedLocationForOpen(intent, location);
      if (!resolved) {
        return;
      }
      locationKeySeen.current = landingKeyForLocation(resolved);
      dispatch({
        type: 'surfaceResolved',
        location: resolved,
        now: Date.now(),
        intentKey: intent.intentKey,
      });
      return;
    }
    if (location?.ok === true) {
      const locationKey = landingKeyForLocation(location.value);
      if (locationKeySeen.current !== locationKey && state.status !== 'error') {
        locationKeySeen.current = locationKey;
        const nextTarget = reanchorTargetFor(location.value, targetFromState(state));
        if (nextTarget) {
          dispatch({
            type: 'reanchor',
            target: nextTarget,
            now: Date.now(),
            intentKey: intent.intentKey,
          });
        }
      }
    }
  }, [dispatch, intent, location, state.status]);

  const status = state.status;
  const startedAt =
    state.status === 'resolving' || state.status === 'loading' || state.status === 'placing'
      ? state.startedAt
      : 0;

  useEffect(() => {
    const budget = budgetFor(status);
    if (budget === null) {
      return;
    }
    const delay = Math.max(0, budget - (Date.now() - startedAt));
    const intentKey = intent.intentKey;
    const id = setTimeout((): void => {
      dispatch({ type: 'tick', now: Date.now(), intentKey });
    }, delay);
    return (): void => clearTimeout(id);
  }, [dispatch, intent.intentKey, startedAt, status]);

  useEffect(() => {
    const token = acquireDeferral('chat-open', CHAT_OPEN_DEFERRAL_MS);
    const intentKey = intent.intentKey;
    const cycle = cycleRef.current;
    return (): void => {
      token.release();
      if (cycle) endOpenCycle(cycle);
      dispatch({ type: 'teardown', intentKey });
    };
  }, [dispatch, intent.intentKey]);

  return {
    state,
    dispatch,
    ref: conversationRefFor(intent),
    target,
  };
};

export type ChatOpenSession = ReturnType<typeof useChatOpen>;

/**
 * SQLite window, its rows and facts. Mounted only when the anchor's position is known for
 * channels. An unread open's divider-or-newest decision is made here, from the built rows.
 */
export const useChatOpenWindow = (
  intent: OpenIntent,
  target: ReturnType<typeof classifyOpen>,
  state: OpenState,
  dispatch: (action: OpenAction) => void,
  parentTicket: { md: string | null; id: string | null },
): { window: ConversationWindow; rows: ChatRow[]; lateUnreadDivider: boolean } => {
  const window = useLocalChat(intent, target);
  const rows = useChatRows(intent, window, parentTicket.md, parentTicket.id);
  const { placement, lateDivider } = useUnreadPlacement({
    intent,
    target,
    status: state.status,
    rows,
    window,
  });
  useOpenDebug(intent.intentKey, 'window', {
    rows: window.conversations.length,
    complete: window.isInitialLoadComplete ? 1 : 0,
    reachedStart: window.hasReachedStart ? 1 : 0,
    error: window.initialLoadError ? 1 : 0,
  });
  const facts = useDataFacts(window, target, placement);
  useOpenWindowTelemetry(intent.surface, window, rows, isSkeletonVisible(state, facts));
  const factsSeen = useRef<ReturnType<typeof useDataFacts> | null>(null);

  useExpandTowardTarget({
    status: state.status,
    target,
    containsTarget: facts.containsTarget,
    isInitialLoadComplete: window.isInitialLoadComplete,
    hasReachedStart: window.hasReachedStart,
    conversations: window.conversations,
    loadOlder: window.loadOlder,
    loadNewer: window.loadNewer,
  });

  useEffect(() => {
    if (state.status === 'error') {
      factsSeen.current = null;
      return;
    }
    if (state.status !== 'loading' && state.status !== 'placing' && state.status !== 'ready') {
      return;
    }
    if (factsSeen.current === facts) {
      return;
    }
    factsSeen.current = facts;
    dispatch({
      type: 'dataFactsChanged',
      facts,
      now: Date.now(),
      intentKey: intent.intentKey,
    });
  }, [dispatch, facts, intent.intentKey, state.status]);

  return { window, rows, lateUnreadDivider: lateDivider };
};
