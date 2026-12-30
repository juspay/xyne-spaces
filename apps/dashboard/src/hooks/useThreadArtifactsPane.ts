import { useCallback, useSyncExternalStore } from 'react';
import type { PanelTabCommand } from '../services/XyneAI/XyneAIArtifactsService';
import type {
  PanelFile,
  PanelRequest,
  PanelRequestBody,
} from '../components/SharedWorkspacePanel/SharedWorkspacePanel.types';
import type { PanelCardRef } from '../utils/threadPanelCards';
import { hasStoredPanelTabs } from '../components/SharedWorkspacePanel/panelTabsStorage';

type PanePreference = 'auto' | 'open' | 'closed';

interface ThreadArtifactsPaneEntry {
  artifactCount: number;
  loadFailed: boolean;
  preference: PanePreference;
  panelQueue: readonly PanelRequest[];
  hasLinks: boolean;
  panelRequest: number | null;
}

const MAX_REMEMBERED_THREADS = 200;
const MAX_PENDING_REQUESTS = 20;
const NO_REQUESTS: readonly PanelRequest[] = [];
const EMPTY_ENTRY: ThreadArtifactsPaneEntry = {
  artifactCount: 0,
  loadFailed: false,
  preference: 'auto',
  panelQueue: NO_REQUESTS,
  hasLinks: false,
  panelRequest: null,
};

const entries = new Map<string, ThreadArtifactsPaneEntry>();
const listeners = new Set<() => void>();
const showListeners = new Set<() => void>();
let narrowLayout = false;
let yieldedToAskAI = false;
let newArtifactSeq = 0;

const remember = (conversationId: string, entry: ThreadArtifactsPaneEntry): void => {
  entries.delete(conversationId);
  entries.set(conversationId, entry);
  if (entries.size > MAX_REMEMBERED_THREADS) {
    const oldest = entries.keys().next().value;
    if (oldest !== undefined) {
      entries.delete(oldest);
    }
  }
};

const entryOf = (conversationId: string): ThreadArtifactsPaneEntry => {
  const current = entries.get(conversationId);
  if (current) return current;
  const seeded = hasStoredPanelTabs(conversationId)
    ? { ...EMPTY_ENTRY, hasLinks: true }
    : EMPTY_ENTRY;
  remember(conversationId, seeded);
  return seeded;
};

const notify = (): void => {
  listeners.forEach(listener => listener());
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return (): void => {
    listeners.delete(listener);
  };
};

const requestShow = (): void => {
  showListeners.forEach(listener => listener());
};

export const onThreadPanelShowRequest = (listener: () => void): (() => void) => {
  showListeners.add(listener);
  return (): void => {
    showListeners.delete(listener);
  };
};

export const setThreadPanelsYieldToAskAI = (yielded: boolean): void => {
  if (yieldedToAskAI === yielded) {
    return;
  }
  yieldedToAskAI = yielded;
  notify();
};

const writeEntry = (conversationId: string, next: ThreadArtifactsPaneEntry): void => {
  const current = entryOf(conversationId);
  if (
    current.artifactCount === next.artifactCount &&
    current.loadFailed === next.loadFailed &&
    current.preference === next.preference &&
    current.panelQueue === next.panelQueue &&
    current.hasLinks === next.hasLinks &&
    current.panelRequest === next.panelRequest
  ) {
    return;
  }
  remember(conversationId, next);
  notify();
};

const queueRequest = (
  conversationId: string,
  body: PanelRequestBody,
  changes: Partial<ThreadArtifactsPaneEntry> = {},
): void => {
  const current = entryOf(conversationId);
  newArtifactSeq += 1;
  writeEntry(conversationId, {
    ...current,
    ...changes,
    panelQueue: [...current.panelQueue, { ...body, seq: newArtifactSeq }].slice(
      -MAX_PENDING_REQUESTS,
    ),
  });
};

export const setThreadArtifactCount = (conversationId: string, artifactCount: number): void => {
  const current = entryOf(conversationId);
  writeEntry(conversationId, { ...current, artifactCount, loadFailed: false });
};

export const setThreadArtifactsLoadFailed = (conversationId: string): void => {
  const current = entryOf(conversationId);
  writeEntry(conversationId, { ...current, loadFailed: true });
};

export const announceNewThreadArtifact = (conversationId: string, artifactId: string): void => {
  queueRequest(conversationId, { kind: 'artifact', artifactId }, { preference: 'open' });
};

export const announceThreadLink = (conversationId: string, url: string): void => {
  queueRequest(conversationId, { kind: 'link', url }, { preference: 'open', hasLinks: true });
  requestShow();
};

export const announceThreadFile = (conversationId: string, file: PanelFile): void => {
  queueRequest(conversationId, { kind: 'file', file }, { preference: 'open', hasLinks: true });
  requestShow();
};

export const announceThreadCard = (conversationId: string, card: PanelCardRef): void => {
  queueRequest(conversationId, { kind: 'card', card }, { preference: 'open', hasLinks: true });
  requestShow();
};

export const announceThreadBrowser = (conversationId: string): void => {
  queueRequest(conversationId, { kind: 'link', url: null }, { preference: 'open', hasLinks: true });
};

export const sendThreadPanelCommand = (conversationId: string, command: PanelTabCommand): void => {
  queueRequest(conversationId, { kind: 'command', command });
};

export const consumeThreadPanelQueue = (conversationId: string, throughSeq: number): void => {
  const current = entries.get(conversationId);
  if (!current?.panelQueue.some(pending => pending.seq <= throughSeq)) {
    return;
  }
  const left = current.panelQueue.filter(pending => pending.seq > throughSeq);
  writeEntry(conversationId, { ...current, panelQueue: left.length > 0 ? left : NO_REQUESTS });
};

export const dropThreadPanelRequests = (
  conversationId: string,
  kinds: ReadonlySet<PanelRequest['kind']>,
): void => {
  const current = entries.get(conversationId);
  if (!current?.panelQueue.some(pending => kinds.has(pending.kind))) {
    return;
  }
  const left = current.panelQueue.filter(pending => !kinds.has(pending.kind));
  writeEntry(conversationId, { ...current, panelQueue: left.length > 0 ? left : NO_REQUESTS });
};

export const requestThreadPanel = (conversationId: string): void => {
  const current = entryOf(conversationId);
  newArtifactSeq += 1;
  writeEntry(conversationId, {
    ...current,
    preference: 'open',
    hasLinks: true,
    panelRequest: newArtifactSeq,
  });
};

export const closeThreadPanel = (conversationId: string): void => {
  const current = entryOf(conversationId);
  writeEntry(conversationId, { ...current, preference: 'closed', panelRequest: null });
};

export const consumeThreadPanelRequest = (conversationId: string, seq: number): void => {
  const current = entries.get(conversationId);
  if (current?.panelRequest !== seq) {
    return;
  }
  writeEntry(conversationId, { ...current, panelRequest: null });
};

export const channelPanelKey = (channelId: string): string => `channel:${channelId}`;

export const setThreadArtifactsNarrowLayout = (narrow: boolean): void => {
  if (narrowLayout === narrow) {
    return;
  }
  narrowLayout = narrow;
  notify();
};

const setPreference = (conversationId: string, preference: PanePreference): void => {
  const current = entryOf(conversationId);
  writeEntry(conversationId, { ...current, preference });
  if (preference === 'open') {
    requestShow();
  }
};

const isPaneOpen = (entry: ThreadArtifactsPaneEntry, narrow: boolean): boolean => {
  if (entry.artifactCount === 0 && !entry.hasLinks) {
    return entry.loadFailed && entry.preference === 'open';
  }
  if (entry.preference === 'auto') {
    return !narrow;
  }
  return entry.preference === 'open';
};

export interface ThreadArtifactsPane {
  artifactCount: number;
  hasLinks: boolean;
  loadFailed: boolean;
  panelQueue: readonly PanelRequest[];
  panelRequest: number | null;
  isOpen: boolean;
  open: () => void;
  close: () => void;
  toggle: () => void;
}

export function useThreadArtifactsPane(
  conversationId: string | null | undefined,
): ThreadArtifactsPane {
  const entry = useSyncExternalStore(subscribe, () =>
    conversationId ? entryOf(conversationId) : EMPTY_ENTRY,
  );
  const narrow = useSyncExternalStore(subscribe, () => narrowLayout);
  const yielded = useSyncExternalStore(subscribe, () => yieldedToAskAI);
  const isOpen = !yielded && isPaneOpen(entry, narrow);

  const open = useCallback((): void => {
    if (conversationId) {
      setPreference(conversationId, 'open');
    }
  }, [conversationId]);

  const close = useCallback((): void => {
    if (conversationId) {
      setPreference(conversationId, 'closed');
    }
  }, [conversationId]);

  const toggle = useCallback((): void => {
    if (conversationId) {
      setPreference(conversationId, isOpen ? 'closed' : 'open');
    }
  }, [conversationId, isOpen]);

  return {
    artifactCount: entry.artifactCount,
    hasLinks: entry.hasLinks,
    loadFailed: entry.loadFailed,
    panelQueue: entry.panelQueue,
    panelRequest: entry.panelRequest,
    isOpen,
    open,
    close,
    toggle,
  };
}
