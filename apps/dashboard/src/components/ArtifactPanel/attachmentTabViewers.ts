import {
  createAttachmentViewer,
  type AttachmentRef,
  type AttachmentViewerRef,
} from '../../machines/attachmentViewerMachine';

export interface AttachmentTabPosition {
  attachments: readonly AttachmentRef[];
  index: number;
}

type PositionListener = (position: AttachmentTabPosition) => void;

interface LiveViewer {
  viewer: AttachmentViewerRef;
  stopListening: () => void;
  hiddenSince: number;
}

const MAX_LIVE_VIEWERS = 4;
const PARKED_LIFETIME_MS = 10 * 60 * 1000;
const SWEEP_INTERVAL_MS = 60 * 1000;

const liveViewers = new Map<string, LiveViewer>();
let shownTabId: string | null = null;
let sweepTimer: number | null = null;
let stopWatchingMemory: (() => void) | null = null;

const hasHiddenViewers = (): boolean => [...liveViewers.keys()].some(tabId => tabId !== shownTabId);

const syncSweep = (): void => {
  if (hasHiddenViewers()) {
    sweepTimer ??= window.setInterval(() => {
      const now = Date.now();
      sleepHiddenViewers(live => now - live.hiddenSince < PARKED_LIFETIME_MS);
    }, SWEEP_INTERVAL_MS);
    return;
  }
  if (sweepTimer !== null) {
    window.clearInterval(sweepTimer);
    sweepTimer = null;
  }
};

const release = (tabId: string): void => {
  const live = liveViewers.get(tabId);
  if (!live) return;
  live.stopListening();
  live.viewer.stop();
  liveViewers.delete(tabId);
  if (shownTabId === tabId) shownTabId = null;
};

function sleepHiddenViewers(keep: (live: LiveViewer) => boolean): void {
  liveViewers.forEach((live, tabId) => {
    if (tabId !== shownTabId && !keep(live)) release(tabId);
  });
  syncSweep();
}

const watchMemory = (): void => {
  if (stopWatchingMemory) return;
  stopWatchingMemory =
    window.electronAPI?.onBrowserMemoryPressure?.(() => sleepHiddenViewers(() => false)) ?? null;
};

const enforceLimit = (): void => {
  let excess = liveViewers.size - MAX_LIVE_VIEWERS;
  for (const tabId of [...liveViewers.keys()]) {
    if (excess <= 0) break;
    if (tabId === shownTabId) continue;
    release(tabId);
    excess -= 1;
  }
};

export const ensureAttachmentTabViewer = (
  tabId: string,
  position: AttachmentTabPosition,
  onPositionChange: PositionListener,
): AttachmentViewerRef => {
  const live = liveViewers.get(tabId);
  if (live) return live.viewer;

  const viewer = createAttachmentViewer();
  let isOpened = false;
  let last = position;
  const subscription = viewer.subscribe(snapshot => {
    if (!isOpened || snapshot.value === 'closed') return;
    const { attachments, currentIndex } = snapshot.context;
    if (attachments === last.attachments && currentIndex === last.index) return;
    last = { attachments, index: currentIndex };
    onPositionChange(last);
  });
  viewer.send({ type: 'OPEN', attachments: [...position.attachments], startIndex: position.index });
  const opened = viewer.getSnapshot().context;
  last = { attachments: opened.attachments, index: opened.currentIndex };
  isOpened = true;
  liveViewers.set(tabId, {
    viewer,
    stopListening: () => subscription.unsubscribe(),
    hiddenSince: Date.now(),
  });
  watchMemory();
  return viewer;
};

export const moveAttachmentTabViewer = (tabId: string, position: AttachmentTabPosition): void => {
  liveViewers.get(tabId)?.viewer.send({
    type: 'UPDATE',
    attachments: [...position.attachments],
    startIndex: position.index,
  });
};

export const showAttachmentTabViewer = (tabId: string): void => {
  const live = liveViewers.get(tabId);
  if (!live) return;
  liveViewers.delete(tabId);
  liveViewers.set(tabId, live);
  shownTabId = tabId;
  enforceLimit();
  syncSweep();
};

export const hideAttachmentTabViewer = (tabId: string): void => {
  const live = liveViewers.get(tabId);
  if (live) live.hiddenSince = Date.now();
  if (shownTabId === tabId) shownTabId = null;
  syncSweep();
};

export const disposeAttachmentTabViewer = (tabId: string): void => {
  release(tabId);
  syncSweep();
};
