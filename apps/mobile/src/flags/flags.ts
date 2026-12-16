/**
 * Flag runtime: storage, the pinned snapshot, and applying a change.
 *
 * The snapshot is read once and pinned for the process. Expo is explicit that
 * changing the route tree under a live navigator remounts it and drops its
 * state, so a flag that could change mid-session would mean a visible swap, a
 * lost navigation stack and lost scroll positions. Reading synchronously at
 * first access is also what removes the flash — the first frame already renders
 * the right shell
 *
 * A change is applied by `applyFlagChanges()`, which re-reads storage. Only a
 * flag marked `remountsShell` (one that picks the navigator) bumps the
 * generation `(protected)/_layout.tsx` uses as a remount key; a screen-level
 * flag is read through `useFlag()`, which re-renders just that screen.
 */
import { useSyncExternalStore } from 'react';

import { getBoolean, lotusStorage, setBoolean } from '@/src/services/localStorage';

import {
  FLAGS,
  FLAG_KEYS,
  overridingFlag,
  parentFlag,
  remountsShell,
  type FlagKey,
  type ResolvedFlags,
} from './registry';

const STORAGE_PREFIX = '@lotus_flags:';

function storageKey(key: FlagKey): string {
  return `${STORAGE_PREFIX}${key}`;
}

/** What storage holds, ignoring the `requires` and `overriddenBy` rules. The Beta screen's switch position. */
export function storedFlag(key: FlagKey): boolean {
  return getBoolean(storageKey(key)) ?? FLAGS[key].default;
}

function buildSnapshot(): ResolvedFlags {
  const values: Record<string, boolean> = {};

  for (const key of FLAG_KEYS) {
    values[key] = storedFlag(key);
  }

  // A flag whose parent is off stays off, whatever storage holds. Turning the
  // parent back off would otherwise strand the child in a combination that was
  // never meant to ship — the new DMs screen inside the old shell has no search
  // tab, so search becomes unreachable.
  for (const key of FLAG_KEYS) {
    const parent = parentFlag(key);
    if (parent !== undefined && values[parent] !== true) {
      values[key] = false;
    }
  }

  // A flag another one takes the place of is off while that one is on: Chat v3 has its own
  // screens, so the redesigned conversation screens never show over it.
  for (const key of FLAG_KEYS) {
    const overrider = overridingFlag(key);
    if (overrider !== undefined && values[overrider] === true) {
      values[key] = false;
    }
  }

  return values as ResolvedFlags;
}

let snapshot: ResolvedFlags | null = null;

/** Read a flag. Safe anywhere, but should only be called at a seam. */
export function isFlagOn(key: FlagKey): boolean {
  snapshot ??= buildSnapshot();
  return snapshot[key];
}

/** The whole pinned set. For the Beta screen. */
export function flagSnapshot(): ResolvedFlags {
  snapshot ??= buildSnapshot();
  return snapshot;
}

export function setFlag(key: FlagKey, on: boolean): void {
  setBoolean(storageKey(key), on);
}

/**
 * Whether the user has ever set this flag, on or off.
 *
 * Key presence, not value: an explicit `false` is a decision, and only a key
 * storage has never held means the user has not looked at the switch yet.
 */
export function isFlagTouched(key: FlagKey): boolean {
  return lotusStorage.contains(storageKey(key));
}

export function resetFlags(): void {
  for (const key of FLAG_KEYS) {
    lotusStorage.remove(storageKey(key));
  }
}

// --- applying a change -------------------------------------------------------

const listeners = new Set<() => void>();
let generation = 0;
let pending: ReturnType<typeof setTimeout> | null = null;

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Re-pin, and remount only if a flag that shapes the route tree changed; the
 * rest re-render where they are read. Debounced, so flipping three switches in
 * a row applies once rather than three times, and so the caller's toast lands
 * first.
 */
export function applyFlagChanges(delayMs = 450): void {
  if (pending !== null) {
    clearTimeout(pending);
  }

  pending = setTimeout((): void => {
    pending = null;
    const previous = snapshot;
    snapshot = buildSnapshot();
    const next = snapshot;
    // Nothing read the old snapshot, so nothing was built from it.
    if (
      previous !== null &&
      FLAG_KEYS.some(key => remountsShell(key) && previous[key] !== next[key])
    ) {
      generation += 1;
    }
    emit();
  }, delayMs);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return (): void => {
    listeners.delete(listener);
  };
}

function getGeneration(): number {
  return generation;
}

/** Remount key for the protected tree. */
export function useFlagGeneration(): number {
  return useSyncExternalStore(subscribe, getGeneration, getGeneration);
}

// --- react ------------------------------------------------------------------

/**
 * Re-renders when an applied change flips this flag, so a screen-level flag
 * swaps its screen in place without remounting the shell.
 */
export function useFlag(key: FlagKey): boolean {
  const read = (): boolean => isFlagOn(key);
  return useSyncExternalStore(subscribe, read, read);
}

/** Tests only. */
export function resetFlagSnapshotForTest(): void {
  snapshot = null;
}
