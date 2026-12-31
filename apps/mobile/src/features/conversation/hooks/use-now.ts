import { useSyncExternalStore } from 'react';
import { AppState, type AppStateStatus, type NativeEventSubscription } from 'react-native';

/** Relative labels ("5m", "in 2h") change by the minute, so the clock ticks no faster. */
const TICK_MS = 60_000;

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let foreground: NativeEventSubscription | null = null;
let now = Date.now();

// The next tick is due a minute after `now` was read, not a minute after the
// clock started, so no label is ever more than a minute behind.
function scheduleTick(): void {
  timer = setTimeout(tick, TICK_MS - (Date.now() - now));
}

function tick(): void {
  if (timer !== null) clearTimeout(timer);
  now = Date.now();
  scheduleTick();
  listeners.forEach(listener => listener());
}

// Timers do not run while the app is in the background, so the labels catch
// up the moment it returns instead of at the next tick.
function tickOnForeground(state: AppStateStatus): void {
  if (state === 'active') tick();
}

// One clock for every row on screen, running only while some row listens. It
// starts without moving `now`: the first row has just rendered with it, and a
// changed snapshot would render that row a second time.
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (timer === null) {
    scheduleTick();
    foreground = AppState.addEventListener('change', tickOnForeground);
  }
  return (): void => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== null) {
      clearTimeout(timer);
      timer = null;
      foreground?.remove();
      foreground = null;
    }
  };
}

function getSnapshot(): number {
  // With no clock running the last tick can be long gone; a row mounting then
  // starts from the real time. Within a minute it stays put, so React's
  // repeated reads agree.
  if (timer === null && Date.now() - now >= TICK_MS) now = Date.now();
  return now;
}

/**
 * The time (ms) to word relative times against, refreshed once a minute and
 * when the app returns to the foreground, so a memoised row's "5m" moves on
 * without its props changing.
 */
export function useNow(): number {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * What `words` makes of the clock, refreshed like `useNow` but rendering only
 * when the words change (a thread row's "Today" turning into "Yesterday"), so
 * a row on screen does not render every minute. `words` should be stable.
 */
export function useNowWords(words: (nowMs: number) => string | undefined): string | undefined {
  const read = (): string | undefined => words(getSnapshot());
  return useSyncExternalStore(subscribe, read, read);
}
