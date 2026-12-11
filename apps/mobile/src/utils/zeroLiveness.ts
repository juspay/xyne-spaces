import { useSyncExternalStore } from 'react';
import type { Zero } from '@rocicorp/zero';

/**
 * After iOS suspends the app, Zero keeps reporting `connected` for up to a ping timeout
 * (10 s) although its socket is dead, and its in-memory results are stale. Zero is
 * "suspect" from the resume until it re-handshakes or stays connected past that timeout.
 * Leaving `connected` does not clear it: Zero keeps its stale results marked `complete` while
 * down, so only a new handshake (or the timeout while still connected) vouches for them.
 */
export const RESUME_VERIFY_MS = 16_000;

export type AppStateSource = {
  currentState: string;
  addEventListener: (type: 'change', listener: (state: string) => void) => { remove: () => void };
};

let connected = false;
let fresh = false; // handshaken since the app last went to the background
let away = false; // backgrounded, and not active again yet
let suspect = false;
let verifyTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function cancelVerify(): void {
  if (!verifyTimer) return;
  clearTimeout(verifyTimer);
  verifyTimer = null;
}

function setSuspect(next: boolean): void {
  if (!next) cancelVerify();
  if (suspect === next) return;
  suspect = next;
  listeners.forEach(l => l());
}

/** True while Zero's results since a resume are not verified: they may be stale. */
export const isZeroSuspect = (): boolean => suspect;

/**
 * Suspect, or about to be: a notification tap can arrive between the resume and its `active`
 * event, before the resume marks Zero suspect, while its `connected` may be a dead socket.
 */
export const isZeroUnverified = (): boolean => suspect || (away && connected && !fresh);

export function subscribeZeroSuspect(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const useZeroSuspect = (): boolean =>
  useSyncExternalStore(subscribeZeroSuspect, isZeroSuspect, isZeroSuspect);

export function noteZeroConnection(name: string): void {
  const was = connected;
  connected = name === 'connected';
  if (connected && !was) {
    fresh = true;
    setSuspect(false); // a real re-handshake
  } else if (!connected) {
    cancelVerify(); // it cannot be verified by staying connected; the next handshake clears it
  }
}

export function noteAppState(state: string, wasBackgrounded: boolean): void {
  if (state === 'background') {
    fresh = false;
    away = true;
  } else if (state === 'active') {
    away = false;
  }
  if (state !== 'active' || !wasBackgrounded || !connected || fresh) return;
  setSuspect(true);
  if (verifyTimer) clearTimeout(verifyTimer);
  verifyTimer = setTimeout(() => setSuspect(false), RESUME_VERIFY_MS);
}

/** Feeds Zero's connection state and the app state into the suspicion above. */
export function subscribeZeroLiveness(zero: Zero, appState: AppStateSource): () => void {
  let backgrounded = false;
  noteZeroConnection(zero.connection.state.current.name);
  const unsubscribe = zero.connection.state.subscribe(state => noteZeroConnection(state.name));
  const sub = appState.addEventListener('change', state => {
    const resumed = backgrounded;
    if (state === 'background') backgrounded = true;
    else if (state === 'active') backgrounded = false;
    noteAppState(state, resumed);
  });
  return () => {
    unsubscribe();
    sub.remove();
    connected = false;
    fresh = false;
    away = false;
    setSuspect(false);
  };
}
