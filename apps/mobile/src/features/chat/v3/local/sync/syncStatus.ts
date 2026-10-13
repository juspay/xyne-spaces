import { useCallback, useEffect, useState } from 'react';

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
