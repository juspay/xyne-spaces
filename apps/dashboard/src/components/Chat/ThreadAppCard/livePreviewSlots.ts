import { useEffect, useId, useSyncExternalStore, type RefObject } from 'react';

export interface PreviewSlotOptions {
  maxLive: number;
  graceMs: number;
  idleMs: number;
  visibleRatio: number;
}

interface SlotEntry {
  element: Element;
  visible: boolean;
  leftAt: number | null;
}

export interface PreviewSlots {
  register: (id: string, element: Element) => () => void;
  isLive: (id: string) => boolean;
  subscribe: (listener: () => void) => () => void;
}

export const PREVIEW_SLOT_OPTIONS: PreviewSlotOptions = {
  maxLive: 2,
  graceMs: 3000,
  idleMs: 200,
  visibleRatio: 0.4,
};

export function createPreviewSlots(
  options: PreviewSlotOptions = PREVIEW_SLOT_OPTIONS,
  createObserver: (
    callback: IntersectionObserverCallback,
    init: IntersectionObserverInit,
  ) => IntersectionObserver = (callback, init) => new IntersectionObserver(callback, init),
): PreviewSlots {
  const entries = new Map<string, SlotEntry>();
  const byElement = new Map<Element, string>();
  const listeners = new Set<() => void>();
  let live: readonly string[] = [];
  let scrolling = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let graceTimer: ReturnType<typeof setTimeout> | null = null;
  let observer: IntersectionObserver | null = null;

  const position = (id: string): number =>
    entries.get(id)?.element.getBoundingClientRect().top ?? Number.POSITIVE_INFINITY;

  const inGrace = (entry: SlotEntry, now: number): boolean =>
    entry.leftAt !== null && now - entry.leftAt < options.graceMs;

  const setLive = (next: readonly string[]): void => {
    if (next.length === live.length && next.every((id, index) => live[index] === id)) return;
    live = next;
    listeners.forEach(listener => listener());
  };

  const scheduleGraceCheck = (now: number): void => {
    if (graceTimer) clearTimeout(graceTimer);
    graceTimer = null;
    const waits = live
      .map(id => entries.get(id))
      .filter((entry): entry is SlotEntry => entry !== undefined && inGrace(entry, now))
      .map(entry => options.graceMs - (now - (entry.leftAt ?? now)));
    if (waits.length === 0) return;
    graceTimer = setTimeout(recompute, Math.max(0, Math.min(...waits)));
  };

  function recompute(): void {
    if (typeof document !== 'undefined' && document.hidden) {
      setLive([]);
      return;
    }
    const now = Date.now();
    const kept = live.filter(id => {
      const entry = entries.get(id);
      return entry !== undefined && (entry.visible || inGrace(entry, now));
    });
    if (!scrolling) {
      const waiting = [...entries.entries()]
        .filter(([id, entry]) => entry.visible && !kept.includes(id))
        .map(([id]) => id)
        .sort((a, b) => position(a) - position(b));
      for (const id of waiting) {
        if (kept.length < options.maxLive) {
          kept.push(id);
          continue;
        }
        const leaving = kept.findIndex(keptId => !entries.get(keptId)?.visible);
        if (leaving === -1) break;
        kept.splice(leaving, 1, id);
      }
    }
    setLive(kept);
    scheduleGraceCheck(now);
  }

  const onScroll = (): void => {
    scrolling = true;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      scrolling = false;
      idleTimer = null;
      recompute();
    }, options.idleMs);
  };

  const onIntersect: IntersectionObserverCallback = records => {
    const now = Date.now();
    for (const record of records) {
      const id = byElement.get(record.target);
      const entry = id ? entries.get(id) : undefined;
      if (!entry) continue;
      const visible = record.isIntersecting && record.intersectionRatio >= options.visibleRatio;
      if (entry.visible && !visible) entry.leftAt = now;
      if (visible) entry.leftAt = null;
      entry.visible = visible;
    }
    recompute();
  };

  const start = (): void => {
    observer = createObserver(onIntersect, { threshold: [0, options.visibleRatio, 1] });
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    document.addEventListener('visibilitychange', recompute);
  };

  const stop = (): void => {
    observer?.disconnect();
    observer = null;
    document.removeEventListener('scroll', onScroll, { capture: true });
    document.removeEventListener('visibilitychange', recompute);
    if (idleTimer) clearTimeout(idleTimer);
    if (graceTimer) clearTimeout(graceTimer);
    idleTimer = null;
    graceTimer = null;
    scrolling = false;
  };

  const register = (id: string, element: Element): (() => void) => {
    if (entries.size === 0) start();
    entries.set(id, { element, visible: false, leftAt: null });
    byElement.set(element, id);
    observer?.observe(element);
    return (): void => {
      observer?.unobserve(element);
      byElement.delete(element);
      entries.delete(id);
      if (entries.size === 0) stop();
      recompute();
    };
  };

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return (): void => {
      listeners.delete(listener);
    };
  };

  return { register, isLive: id => live.includes(id), subscribe };
}

let sharedSlots: PreviewSlots | null = null;

const slots = (): PreviewSlots => {
  sharedSlots ??= createPreviewSlots();
  return sharedSlots;
};

export function useLivePreviewSlot(
  id: string,
  ref: RefObject<Element | null>,
  enabled: boolean,
): boolean {
  const key = `${id}:${useId()}`;
  useEffect(() => {
    const element = ref.current;
    if (!enabled || !element) return undefined;
    return slots().register(key, element);
  }, [key, ref, enabled]);
  const live = useSyncExternalStore(slots().subscribe, () => slots().isLive(key));
  return enabled && live;
}
