/**
 * Runs someone stopped (cancelled, or interrupted by a new message), remembered for a day so a brain
 * build's end can tell a stop from a finish: a stopped batch never starts the next one, even when its
 * run reports `completed` (an interrupt ends the run normally). Written by run-control.ts for every
 * stop, read by brain-card.ts brainBuildRunEnded.
 */
import { redisService } from "../redis.js";

const stoppedKey = (sessionId: string) => `brain-card:stopped:${sessionId}`;
const STOPPED_TTL_SECONDS = 24 * 60 * 60;

/** How long a stop waits for Redis before it goes on without the note: Redis being down must not hold up a stop. */
const NOTE_WAIT_MS = 500;

/** What a cancel leaves; an interrupt, whose run may still be started again if it is lost, leaves "1". */
const CANCELLED = "cancelled";

/** Remember that run `sessionId` was stopped. Never throws, and never holds the stop up for long. */
export async function noteRunStopped(sessionId: string, how: "cancel" | "interrupt-with-reply" = "interrupt-with-reply"): Promise<void> {
  if (!sessionId) return;
  let timer: NodeJS.Timeout | undefined;
  try {
    const redis = redisService.getConnection();
    // An interrupt that comes after a cancel leaves it a cancel.
    const noted = (how === "cancel"
      ? redis.set(stoppedKey(sessionId), CANCELLED, "EX", STOPPED_TTL_SECONDS)
      : redis.set(stoppedKey(sessionId), "1", "EX", STOPPED_TTL_SECONDS, "NX")
    ).catch(() => undefined);
    await Promise.race([noted, new Promise((resolve) => { timer = setTimeout(resolve, NOTE_WAIT_MS); })]);
  } catch {
    // No Redis connection: the stop itself still goes ahead.
  } finally {
    clearTimeout(timer);
  }
}

/** Whether any of these runs was stopped. */
export async function anyRunStopped(sessionIds: string[]): Promise<boolean> {
  const redis = redisService.getConnection();
  for (const sessionId of sessionIds) {
    if (sessionId && (await redis.get(stoppedKey(sessionId)).catch(() => null))) return true;
  }
  return false;
}

/** Whether this run was cancelled, not merely interrupted: nothing may start it again. */
export async function runCancelled(sessionId: string): Promise<boolean> {
  return (await redisService.getConnection().get(stoppedKey(sessionId)).catch(() => null)) === CANCELLED;
}
