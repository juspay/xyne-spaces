import { useSyncExternalStore } from 'react';

export interface LocalPreference<T> {
  key: string;
  get: () => T;
  set: (value: T) => void;
  use: () => T;
}

export function createLocalPreference<T extends string | boolean>(
  key: string,
  fallback: T,
  parse: (stored: string | null) => T,
): LocalPreference<T> {
  const listeners = new Set<() => void>();

  const get = (): T => {
    try {
      return parse(localStorage.getItem(key));
    } catch {
      return fallback;
    }
  };

  const set = (value: T): void => {
    try {
      localStorage.setItem(key, String(value));
    } catch {
      return;
    }
    listeners.forEach(listener => listener());
  };

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    const onStorage = (event: StorageEvent): void => {
      if (event.key === key) listener();
    };
    window.addEventListener('storage', onStorage);
    return (): void => {
      listeners.delete(listener);
      window.removeEventListener('storage', onStorage);
    };
  };

  function usePreference(): T {
    return useSyncExternalStore(subscribe, get);
  }

  return { key, get, set, use: usePreference };
}
