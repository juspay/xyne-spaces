import { useCallback, useEffect, useRef, useState } from 'react';

/** What the read side needs to know about a sync hook. */
export type SyncStatus = {
  /** The newest page (or whole thread) reached SQLite once. */
  latestDone: boolean;
  /** The requested page(s) reached SQLite; true when nothing is requested. */
  pageDone: boolean;
  error: string | null;
  /** Re-subscribes the queries. */
  retry: () => void;
};

type Details = { type: string; error?: { message?: string } };

export const errorOf = (details: Details): string | null =>
  details.type === 'error' ? (details.error?.message ?? 'Could not load messages') : null;

/** `off` is true for one render after `retry`, which drops and re-creates the Zero views. */
export function useRetryPause(): { off: boolean; retry: () => void } {
  const [off, setOff] = useState(false);
  useEffect(() => {
    if (off) setOff(false);
  }, [off]);
  const retry = useCallback(() => setOff(true), []);
  return { off, retry };
}

/**
 * Starts `ask` (which returns its cancel) whenever `on` turns true, and again for each new
 * `key` while it is. Only a new `key`, a newer ask or unmounting cancels it: `on` turning false
 * (Zero is trusted again, or the screen lost focus) lets it finish and settle, as nothing else
 * would tell the screen its page is in.
 */
export function useAskWhile(on: boolean, key: string, ask: () => () => void): void {
  const askRef = useRef(ask);
  askRef.current = ask;
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!on) return;
    cancel.current?.(); // the newer ask settles in its place
    cancel.current = askRef.current();
  }, [on, key]);
  useEffect(
    () => (): void => {
      cancel.current?.();
      cancel.current = null;
    },
    [key],
  );
}
