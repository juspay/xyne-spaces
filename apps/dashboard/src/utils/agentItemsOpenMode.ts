import { useSyncExternalStore } from 'react';

export type AgentItemsOpenMode = 'dialog' | 'side-panel';

export const AGENT_ITEMS_OPEN_MODE_KEY = 'xyne:agent-items-open-mode';

const listeners = new Set<() => void>();

export const getAgentItemsOpenMode = (): AgentItemsOpenMode => {
  try {
    return localStorage.getItem(AGENT_ITEMS_OPEN_MODE_KEY) === 'side-panel'
      ? 'side-panel'
      : 'dialog';
  } catch {
    return 'dialog';
  }
};

export const setAgentItemsOpenMode = (mode: AgentItemsOpenMode): void => {
  try {
    localStorage.setItem(AGENT_ITEMS_OPEN_MODE_KEY, mode);
  } catch {
    return;
  }
  listeners.forEach(listener => listener());
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  const onStorage = (event: StorageEvent): void => {
    if (event.key === AGENT_ITEMS_OPEN_MODE_KEY) listener();
  };
  window.addEventListener('storage', onStorage);
  return (): void => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
};

export const useAgentItemsOpenMode = (): AgentItemsOpenMode =>
  useSyncExternalStore(subscribe, getAgentItemsOpenMode);
