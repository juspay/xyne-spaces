import { useCallback, useSyncExternalStore } from 'react';
import type { WorkspaceTabId } from '../components/AIScreen/Workspace/WorkspacePane';

type PanePreference = 'auto' | 'open' | 'closed';

export interface NewThreadArtifact {
  id: string;
  tab: WorkspaceTabId;
  seq: number;
}

interface ThreadArtifactsPaneEntry {
  artifactCount: number;
  preference: PanePreference;
  newArtifact: NewThreadArtifact | null;
}

const MAX_REMEMBERED_THREADS = 200;
const EMPTY_ENTRY: ThreadArtifactsPaneEntry = {
  artifactCount: 0,
  preference: 'auto',
  newArtifact: null,
};

const entries = new Map<string, ThreadArtifactsPaneEntry>();
const listeners = new Set<() => void>();
let narrowLayout = false;
let newArtifactSeq = 0;

const notify = (): void => {
  listeners.forEach(listener => listener());
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return (): void => {
    listeners.delete(listener);
  };
};

const writeEntry = (conversationId: string, next: ThreadArtifactsPaneEntry): void => {
  const current = entries.get(conversationId) ?? EMPTY_ENTRY;
  if (
    current.artifactCount === next.artifactCount &&
    current.preference === next.preference &&
    current.newArtifact === next.newArtifact
  ) {
    return;
  }
  entries.delete(conversationId);
  entries.set(conversationId, next);
  if (entries.size > MAX_REMEMBERED_THREADS) {
    const oldest = entries.keys().next().value;
    if (oldest !== undefined) {
      entries.delete(oldest);
    }
  }
  notify();
};

export const setThreadArtifactCount = (conversationId: string, artifactCount: number): void => {
  const current = entries.get(conversationId) ?? EMPTY_ENTRY;
  writeEntry(conversationId, { ...current, artifactCount });
};

export const announceNewThreadArtifact = (
  conversationId: string,
  artifactId: string,
  tab: WorkspaceTabId,
): void => {
  const current = entries.get(conversationId) ?? EMPTY_ENTRY;
  newArtifactSeq += 1;
  writeEntry(conversationId, {
    ...current,
    preference: 'open',
    newArtifact: { id: artifactId, tab, seq: newArtifactSeq },
  });
};

export const consumeNewThreadArtifact = (conversationId: string, seq: number): void => {
  const current = entries.get(conversationId);
  if (current?.newArtifact?.seq !== seq) {
    return;
  }
  writeEntry(conversationId, { ...current, newArtifact: null });
};

export const setThreadArtifactsNarrowLayout = (narrow: boolean): void => {
  if (narrowLayout === narrow) {
    return;
  }
  narrowLayout = narrow;
  notify();
};

const setPreference = (conversationId: string, preference: PanePreference): void => {
  const current = entries.get(conversationId) ?? EMPTY_ENTRY;
  writeEntry(conversationId, { ...current, preference });
};

const isPaneOpen = (entry: ThreadArtifactsPaneEntry, narrow: boolean): boolean => {
  if (entry.artifactCount === 0) {
    return false;
  }
  if (entry.preference === 'auto') {
    return !narrow;
  }
  return entry.preference === 'open';
};

export interface ThreadArtifactsPane {
  artifactCount: number;
  newArtifact: NewThreadArtifact | null;
  isOpen: boolean;
  open: () => void;
  close: () => void;
  toggle: () => void;
}

export function useThreadArtifactsPane(
  conversationId: string | null | undefined,
): ThreadArtifactsPane {
  const entry = useSyncExternalStore(subscribe, () =>
    conversationId ? (entries.get(conversationId) ?? EMPTY_ENTRY) : EMPTY_ENTRY,
  );
  const narrow = useSyncExternalStore(subscribe, () => narrowLayout);
  const isOpen = isPaneOpen(entry, narrow);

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
    newArtifact: entry.newArtifact,
    isOpen,
    open,
    close,
    toggle,
  };
}
