import { useCallback, useSyncExternalStore } from 'react';
import type { PanelTabCommand } from '../services/XyneAI/XyneAIArtifactsService';
import type { PanelFile } from '../components/SharedWorkspacePanel/SharedWorkspacePanel.types';
import type { PanelCardRef } from '../utils/threadPanelCards';
import { hasStoredPanelTabs } from '../components/SharedWorkspacePanel/panelTabsStorage';

type PanePreference = 'auto' | 'open' | 'closed';

export interface NewThreadArtifact {
  id: string;
  seq: number;
}

export interface NewThreadLink {
  url: string | null;
  seq: number;
}

export interface NewThreadFile {
  file: PanelFile;
  seq: number;
}

export interface NewThreadCard {
  card: PanelCardRef;
  seq: number;
}

export interface ThreadPanelCommand {
  command: PanelTabCommand;
  seq: number;
}

interface ThreadArtifactsPaneEntry {
  artifactCount: number;
  loadFailed: boolean;
  preference: PanePreference;
  newArtifacts: readonly NewThreadArtifact[];
  newLink: NewThreadLink | null;
  newFile: NewThreadFile | null;
  newCard: NewThreadCard | null;
  hasLinks: boolean;
  panelRequest: number | null;
  panelCommands: readonly ThreadPanelCommand[];
}

const MAX_REMEMBERED_THREADS = 200;
const MAX_PENDING_REQUESTS = 20;
const NO_COMMANDS: readonly ThreadPanelCommand[] = [];
const NO_NEW_ARTIFACTS: readonly NewThreadArtifact[] = [];
const EMPTY_ENTRY: ThreadArtifactsPaneEntry = {
  artifactCount: 0,
  loadFailed: false,
  preference: 'auto',
  newArtifacts: NO_NEW_ARTIFACTS,
  newLink: null,
  newFile: null,
  newCard: null,
  hasLinks: false,
  panelRequest: null,
  panelCommands: NO_COMMANDS,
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
    current.newArtifacts === next.newArtifacts &&
    current.newLink === next.newLink &&
    current.newFile === next.newFile &&
    current.newCard === next.newCard &&
    current.hasLinks === next.hasLinks &&
    current.panelRequest === next.panelRequest &&
    current.panelCommands === next.panelCommands
  ) {
    return;
  }
  remember(conversationId, next);
  notify();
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
  const current = entryOf(conversationId);
  newArtifactSeq += 1;
  writeEntry(conversationId, {
    ...current,
    preference: 'open',
    newArtifacts: [...current.newArtifacts, { id: artifactId, seq: newArtifactSeq }].slice(
      -MAX_PENDING_REQUESTS,
    ),
  });
};

export const announceThreadLink = (conversationId: string, url: string): void => {
  const current = entryOf(conversationId);
  newArtifactSeq += 1;
  writeEntry(conversationId, {
    ...current,
    preference: 'open',
    hasLinks: true,
    newLink: { url, seq: newArtifactSeq },
  });
  requestShow();
};

export const announceThreadFile = (conversationId: string, file: PanelFile): void => {
  const current = entryOf(conversationId);
  newArtifactSeq += 1;
  writeEntry(conversationId, {
    ...current,
    preference: 'open',
    hasLinks: true,
    newFile: { file, seq: newArtifactSeq },
  });
  requestShow();
};

export const consumeThreadFile = (conversationId: string, seq: number): void => {
  const current = entries.get(conversationId);
  if (current?.newFile?.seq !== seq) {
    return;
  }
  writeEntry(conversationId, { ...current, newFile: null });
};

export const announceThreadCard = (conversationId: string, card: PanelCardRef): void => {
  const current = entryOf(conversationId);
  newArtifactSeq += 1;
  writeEntry(conversationId, {
    ...current,
    preference: 'open',
    hasLinks: true,
    newCard: { card, seq: newArtifactSeq },
  });
  requestShow();
};

export const consumeThreadCard = (conversationId: string, seq: number): void => {
  const current = entries.get(conversationId);
  if (current?.newCard?.seq !== seq) {
    return;
  }
  writeEntry(conversationId, { ...current, newCard: null });
};

export const announceThreadBrowser = (conversationId: string): void => {
  const current = entryOf(conversationId);
  newArtifactSeq += 1;
  writeEntry(conversationId, {
    ...current,
    preference: 'open',
    hasLinks: true,
    newLink: { url: null, seq: newArtifactSeq },
  });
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

export const sendThreadPanelCommand = (conversationId: string, command: PanelTabCommand): void => {
  const current = entryOf(conversationId);
  newArtifactSeq += 1;
  writeEntry(conversationId, {
    ...current,
    panelCommands: [...current.panelCommands, { command, seq: newArtifactSeq }].slice(
      -MAX_PENDING_REQUESTS,
    ),
  });
};

export const consumeThreadPanelCommands = (conversationId: string, throughSeq: number): void => {
  const current = entries.get(conversationId);
  if (!current?.panelCommands.some(pending => pending.seq <= throughSeq)) {
    return;
  }
  const left = current.panelCommands.filter(pending => pending.seq > throughSeq);
  writeEntry(conversationId, { ...current, panelCommands: left.length > 0 ? left : NO_COMMANDS });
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

export const consumeThreadLink = (conversationId: string, seq: number): void => {
  const current = entries.get(conversationId);
  if (current?.newLink?.seq !== seq) {
    return;
  }
  writeEntry(conversationId, { ...current, newLink: null });
};

export const channelPanelKey = (channelId: string): string => `channel:${channelId}`;

export const consumeNewThreadArtifacts = (conversationId: string, throughSeq: number): void => {
  const current = entries.get(conversationId);
  if (!current?.newArtifacts.some(pending => pending.seq <= throughSeq)) {
    return;
  }
  const left = current.newArtifacts.filter(pending => pending.seq > throughSeq);
  writeEntry(conversationId, {
    ...current,
    newArtifacts: left.length > 0 ? left : NO_NEW_ARTIFACTS,
  });
};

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
  newArtifacts: readonly NewThreadArtifact[];
  newLink: NewThreadLink | null;
  newFile: NewThreadFile | null;
  newCard: NewThreadCard | null;
  panelRequest: number | null;
  panelCommands: readonly ThreadPanelCommand[];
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
    newArtifacts: entry.newArtifacts,
    newLink: entry.newLink,
    newFile: entry.newFile,
    newCard: entry.newCard,
    panelRequest: entry.panelRequest,
    panelCommands: entry.panelCommands,
    isOpen,
    open,
    close,
    toggle,
  };
}
