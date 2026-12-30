import { useCallback, useEffect, useId, useSyncExternalStore, type RefObject } from 'react';

export interface PreviewRunOptions {
  maxLive: number;
  graceMs: number;
}

export interface PreviewRuns {
  start: (id: string, element: Element) => void;
  stop: (id: string) => void;
  isLive: (id: string) => boolean;
  subscribe: (listener: () => void) => () => void;
}

interface RunEntry {
  element: Element;
  offscreenTimer: ReturnType<typeof setTimeout> | null;
}

export const PREVIEW_RUN_OPTIONS: PreviewRunOptions = {
  maxLive: 2,
  graceMs: 3000,
};

export function createPreviewRuns(
  options: PreviewRunOptions = PREVIEW_RUN_OPTIONS,
  createObserver: (
    callback: IntersectionObserverCallback,
    init: IntersectionObserverInit,
  ) => IntersectionObserver = (callback, init) => new IntersectionObserver(callback, init),
): PreviewRuns {
  const runs = new Map<string, RunEntry>();
  const byElement = new Map<Element, string>();
  const listeners = new Set<() => void>();
  let observer: IntersectionObserver | null = null;

  const notify = (): void => listeners.forEach(listener => listener());

  const onVisibilityChange = (): void => {
    if (document.hidden) [...runs.keys()].forEach(id => stop(id));
  };

  const onIntersect: IntersectionObserverCallback = records => {
    for (const record of records) {
      const id = byElement.get(record.target);
      const entry = id ? runs.get(id) : undefined;
      if (!id || !entry) continue;
      if (record.isIntersecting) {
        if (entry.offscreenTimer) clearTimeout(entry.offscreenTimer);
        entry.offscreenTimer = null;
      } else {
        entry.offscreenTimer ??= setTimeout(() => stop(id), options.graceMs);
      }
    }
  };

  const watch = (): IntersectionObserver => {
    if (observer) return observer;
    observer = createObserver(onIntersect, { threshold: 0 });
    document.addEventListener('visibilitychange', onVisibilityChange);
    return observer;
  };

  const unwatch = (): void => {
    observer?.disconnect();
    observer = null;
    document.removeEventListener('visibilitychange', onVisibilityChange);
  };

  function stop(id: string): void {
    const entry = runs.get(id);
    if (!entry) return;
    if (entry.offscreenTimer) clearTimeout(entry.offscreenTimer);
    observer?.unobserve(entry.element);
    byElement.delete(entry.element);
    runs.delete(id);
    if (runs.size === 0) unwatch();
    notify();
  }

  const start = (id: string, element: Element): void => {
    if (document.hidden || runs.has(id)) return;
    for (const oldest of runs.keys()) {
      if (runs.size < options.maxLive) break;
      stop(oldest);
    }
    runs.set(id, { element, offscreenTimer: null });
    byElement.set(element, id);
    watch().observe(element);
    notify();
  };

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return (): void => {
      listeners.delete(listener);
    };
  };

  return { start, stop, isLive: id => runs.has(id), subscribe };
}

let sharedRuns: PreviewRuns | null = null;

const previewRuns = (): PreviewRuns => {
  sharedRuns ??= createPreviewRuns();
  return sharedRuns;
};

export interface LivePreviewRun {
  live: boolean;
  start: () => void;
  stop: () => void;
}

export function useLivePreviewRun(id: string, ref: RefObject<Element | null>): LivePreviewRun {
  const key = `${id}:${useId()}`;
  const live = useSyncExternalStore(
    previewRuns().subscribe,
    () => previewRuns().isLive(key),
    () => false,
  );
  useEffect(() => (): void => previewRuns().stop(key), [key]);
  const start = useCallback((): void => {
    const element = ref.current;
    if (element) previewRuns().start(key, element);
  }, [key, ref]);
  const stop = useCallback((): void => previewRuns().stop(key), [key]);
  return { live, start, stop };
}
