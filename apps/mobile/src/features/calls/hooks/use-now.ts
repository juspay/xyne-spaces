import { useEffect, useState } from 'react';

const TICK_MS = 30_000;

/**
 * The time, refreshed every 30 seconds while `enabled`, so a countdown and a
 * live call's length stay current without a timer per row.
 */
export function useNow(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), TICK_MS);
    return (): void => clearInterval(id);
  }, [enabled]);

  return now;
}
