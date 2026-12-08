import { useSyncExternalStore } from 'react';

/**
 * How many tray cards are up. Android draws them in the root portal host,
 * beside the app rather than over it in a window of their own, so the app
 * hides itself from screen readers while any is up (see the root layout).
 */
let openCount = 0;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** Counts a tray as up; the returned release counts it down, once. */
export function trayOpened(): () => void {
  openCount += 1;
  if (openCount === 1) emit();
  let released = false;
  return (): void => {
    if (released) return;
    released = true;
    openCount -= 1;
    if (openCount === 0) emit();
  };
}

export function anyTrayOpen(): boolean {
  return openCount > 0;
}

/** Listeners hear only when the first tray opens and the last one closes. */
export function subscribeOpenTrays(listener: () => void): () => void {
  listeners.add(listener);
  return (): void => {
    listeners.delete(listener);
  };
}

export function useAnyTrayOpen(): boolean {
  return useSyncExternalStore(subscribeOpenTrays, anyTrayOpen, anyTrayOpen);
}
