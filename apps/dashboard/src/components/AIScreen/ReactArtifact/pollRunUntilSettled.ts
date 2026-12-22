/**
 * The artifact app's fallback when a run's live stream is unavailable to this viewer: read the
 * run's row until it leaves pending/running. Pure, so it is tested without a DOM.
 */

/** Every 2 s for the first minute, then every 15 s, for up to 30 minutes; no reads while the tab is hidden. */
const FAST_INTERVAL_MS = 2_000;
const SLOW_INTERVAL_MS = 15_000;
const FAST_FOR_MS = 60_000;
const GIVE_UP_AFTER_MS = 30 * 60_000;

export interface PollRun {
  /** The run's status (its row); a throw is retried on the next tick. */
  status: () => Promise<string>;
  /** False once the app went away or another watch took over: stop without settling. */
  watching: () => boolean;
  /** Whether the page is hidden: a tick then reads nothing. */
  hidden?: () => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * "settled" when the run left pending/running, "gave-up" after 30 minutes (the caller reconciles
 * anyway, so the app never spins forever), "stopped" when no longer watching.
 */
export async function pollRunUntilSettled({
  status,
  watching,
  hidden = (): boolean => typeof document !== 'undefined' && document.hidden,
  now = Date.now,
  sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms)),
}: PollRun): Promise<'settled' | 'gave-up' | 'stopped'> {
  const start = now();
  while (now() - start < GIVE_UP_AFTER_MS) {
    await sleep(now() - start < FAST_FOR_MS ? FAST_INTERVAL_MS : SLOW_INTERVAL_MS);
    if (!watching()) return 'stopped';
    if (hidden()) continue;
    try {
      const s = await status();
      if (s !== 'pending' && s !== 'running') return 'settled';
    } catch {
      // A failed poll is retried on the next tick.
    }
  }
  return watching() ? 'gave-up' : 'stopped';
}
