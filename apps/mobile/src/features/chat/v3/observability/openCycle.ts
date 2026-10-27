import {
  getElapsedMs,
  getRouteOpenLatencyMs,
  nowMs,
} from '@/src/features/chat/v2/components/chat/chat-list-policy';
import type { ChatOpenPaintSource } from '@/src/features/chat/v2/chatOpenTimingLogger';
import { resolveBaseConversationSurface } from '@/src/features/chat/baseConversationSurface';
import type { NotificationOpenLanding } from '@/src/observability/logging/notification/notificationOpen';

import { firstParam } from '../intent/openIntentSchema';
import type { OpenIntent, OpenSurface } from '../intent/openIntent.types';
import { classifyOpen } from '../machine/revealPolicy';

export type OpenTimingFields = Readonly<Record<string, unknown>>;

export type OpenSummaryInput = {
  cycleId: string;
  channelId: string;
  startedAtMs: number;
  threadId?: string | undefined;
  entryPoint: string;
  notificationOpenKind?: string | undefined;
  routeOpenLatencyMs: number | null;
  firstPaintSource: ChatOpenPaintSource;
  firstPaintLatencyMs: number;
  finalLivePaintLatencyMs: number;
  telemetry: { cacheHit: boolean; cacheRows: number; initialFetchStatus: 'complete' };
};

type SkeletonSurface = 'channel' | 'thread';

/** Where V3's open telemetry goes. The real one wraps V2's loggers (`openSink.ts`). */
export type OpenSink = {
  /** `LOTUS_CHAT_OPEN_TIMING` milestones. */
  timing: (level: 'info' | 'warn', fields: OpenTimingFields) => void;
  /** The `LOTUS_CHAT_OPEN_TIMING` summary at the final live paint. */
  summary: (input: OpenSummaryInput) => void;
  /** The skeleton went up: notification and activity marks, and the skeleton timer. */
  skeletonShown: (input: {
    channelId: string;
    identityKey: string;
    surface: SkeletonSurface;
    isNotification: boolean;
  }) => void;
  /** The skeleton is gone: list ready, the highlight when a message was named, the landing. */
  revealed: (input: {
    channelId: string;
    identityKey: string;
    surface: SkeletonSurface;
    highlight: { messageId: string } | null;
    landing: NotificationOpenLanding | null;
  }) => void;
  /** The open ended while the skeleton was still up. */
  abandoned: (input: { identityKey: string; surface: SkeletonSurface }) => void;
};

/** One open of one chat screen: what its telemetry events share, and what has been reported. */
export type OpenCycle = {
  readonly sink: OpenSink;
  readonly key: string;
  readonly cycleId: string;
  readonly startedAtMs: number;
  readonly routeOpenLatencyMs: number | null;
  readonly channelId: string;
  readonly threadId: string | undefined;
  readonly entryPoint: string;
  readonly notificationOpenKind: 'cold_start' | 'resume' | undefined;
  readonly isNotification: boolean;
  readonly isUnreadOpen: boolean;
  /** The link names a message to land on. */
  readonly namesMessage: boolean;
  readonly unread: {
    count: number | undefined;
    lastViewedAt: number | undefined;
    lastActivityAt: number | undefined;
  };
  seedRows: number | null;
  /** Sync's first answer for the opening page has reached SQLite. */
  isLive: boolean;
  /** An unread open that landed on the newest message because its hold ran out. */
  landedAfterHold: boolean;
  /** The landing the list was revealed on. */
  landedKind: 'unread' | 'tail' | 'anchor' | null;
  hasRowsVisible: boolean;
  /** The identity whose skeleton is up and not yet revealed: it outlives a remount of the list. */
  skeletonFor: string | null;
  firstPaint: { latencyMs: number; source: ChatOpenPaintSource } | null;
  didLogSummary: boolean;
  didLogUnreadOutcome: boolean;
};

/** V2's `entryPoint` values, from V3's entry and surface. */
export const openEntryPoint = (intent: OpenIntent): string => {
  const { entry, surface, hint } = intent;
  if (entry === 'notification' || entry === 'activity') return entry;
  if (surface.kind === 'channel') {
    const base = resolveBaseConversationSurface(hint.scopeType, hint.listSurface);
    return `${base}_${entry === 'deeplink' ? 'deeplink' : 'direct'}`;
  }
  if (entry === 'deeplink') return 'thread_deeplink';
  return entry === 'tap' ? 'channel_thread' : 'thread_route';
};

const cycleKey = (surface: OpenSurface): string =>
  `${surface.channelId}:${surface.kind === 'channel' ? '' : surface.threadId}`;

// A screen's list and window find their cycle here: ChatConversationView carries no props for it.
// Keyed by chat rather than intentKey, which resolving a thread to a ticket thread changes.
const cycles = new Map<string, OpenCycle>();

export const openCycleFor = (surface: OpenSurface): OpenCycle | undefined =>
  cycles.get(cycleKey(surface));

export const beginOpenCycle = (intent: OpenIntent, sink: OpenSink): OpenCycle => {
  const { surface, hint, raw } = intent;
  const kind = firstParam(raw['notificationOpenKind']);
  const cycle: OpenCycle = {
    sink,
    key: cycleKey(surface),
    cycleId: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    startedAtMs: nowMs(),
    routeOpenLatencyMs: getRouteOpenLatencyMs(Number(firstParam(raw['openStartedAtMs']))),
    channelId: surface.channelId,
    threadId: surface.kind === 'channel' ? undefined : surface.threadId,
    entryPoint: openEntryPoint(intent),
    notificationOpenKind: kind === 'cold_start' || kind === 'resume' ? kind : undefined,
    isNotification: intent.entry === 'notification',
    isUnreadOpen: surface.kind === 'channel' && classifyOpen(intent).kind === 'unread',
    namesMessage: hint.messageId !== undefined,
    unread: {
      count: hint.unreadCount,
      lastViewedAt: hint.unreadBoundaryAt,
      lastActivityAt: hint.unreadLastActivityAt,
    },
    seedRows: null,
    isLive: false,
    landedAfterHold: false,
    landedKind: null,
    hasRowsVisible: false,
    firstPaint: null,
    didLogSummary: false,
    didLogUnreadOutcome: false,
    skeletonFor: null,
  };
  cycles.set(cycle.key, cycle);
  return cycle;
};

/** Only the screen's own cycle ends it: a newer screen of the same chat has replaced it. */
export const endOpenCycle = (cycle: OpenCycle): void => {
  if (cycle.skeletonFor !== null) {
    cycle.sink.abandoned({
      identityKey: cycle.skeletonFor,
      surface: cycle.threadId === undefined ? 'channel' : 'thread',
    });
    cycle.skeletonFor = null;
  }
  if (cycles.get(cycle.key) === cycle) cycles.delete(cycle.key);
};

export const elapsedMs = (cycle: OpenCycle): number => getElapsedMs(cycle.startedAtMs);

const logSummaryOnce = (cycle: OpenCycle): void => {
  if (cycle.didLogSummary || !cycle.hasRowsVisible || !cycle.isLive || !cycle.firstPaint) return;
  cycle.didLogSummary = true;
  const seedRows = cycle.seedRows ?? 0;
  cycle.sink.summary({
    cycleId: cycle.cycleId,
    channelId: cycle.channelId,
    startedAtMs: cycle.startedAtMs,
    threadId: cycle.threadId,
    entryPoint: cycle.entryPoint,
    notificationOpenKind: cycle.notificationOpenKind,
    routeOpenLatencyMs: cycle.routeOpenLatencyMs,
    firstPaintSource: cycle.firstPaint.source,
    firstPaintLatencyMs: cycle.firstPaint.latencyMs,
    finalLivePaintLatencyMs: elapsedMs(cycle),
    telemetry: { cacheHit: seedRows > 0, cacheRows: seedRows, initialFetchStatus: 'complete' },
  });
};

/** The rows SQLite held when the screen opened (V2's cache seed). */
export const noteSeedRows = (cycle: OpenCycle, rows: number): void => {
  cycle.seedRows ??= rows;
};

/** Sync answered for the opening page. */
export const noteLive = (cycle: OpenCycle): void => {
  cycle.isLive = true;
  logSummaryOnce(cycle);
};

/** A row is on screen. The first one is the first paint; the summary waits for live data. */
export const noteRowsVisible = (cycle: OpenCycle): void => {
  cycle.hasRowsVisible = true;
  cycle.firstPaint ??= {
    latencyMs: elapsedMs(cycle),
    source: cycle.isLive ? 'backend' : 'local',
  };
  logSummaryOnce(cycle);
};

/** V2's `chat_open_data_state` milestone, for V3's single SQLite window. */
export const logDataState = (
  cycle: OpenCycle,
  data: { windowRows: number; rows: number; isLoadComplete: boolean; hasPlaceholder: boolean },
): void => {
  cycle.sink.timing('info', {
    milestone: 'chat_open_data_state',
    cycleId: cycle.cycleId,
    channelId: cycle.channelId,
    entryPoint: cycle.entryPoint,
    ...(cycle.isNotification ? { notificationOpen: true } : {}),
    ...(cycle.namesMessage ? { hasRequestedAnchor: true } : {}),
    seedRows: cycle.seedRows,
    messageRows: data.windowRows,
    latestRows: cycle.isLive ? data.windowRows : 0,
    displaySource: data.windowRows > 0 ? 'window' : 'empty',
    paintRows: data.rows,
    displayRows: data.rows,
    initialLoadComplete: data.isLoadComplete,
    openPhase: cycle.isLive ? 'liveFresh' : 'liveHydrating',
    placeholderShown: data.hasPlaceholder,
    openLatencyMs: elapsedMs(cycle),
  });
};
