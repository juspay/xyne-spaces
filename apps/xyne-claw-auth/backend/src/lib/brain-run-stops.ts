/**
 * Runs someone stopped (cancelled, or interrupted by a new message), remembered for a day so a brain
 * build's end can tell a stop from a finish: a stopped batch never starts the next one, even when its
 * run reports `completed` (an interrupt ends the run normally). Written by run-control.ts for every
 * stop, read by brain-card.ts brainBuildRunEnded.
 */
import { redisService } from "../redis.js";

const stoppedKey = (sessionId: string) => `brain-card:stopped:${sessionId}`;
const STOPPED_TTL_SECONDS = 24 * 60 * 60;

/** Remember that run `sessionId` was stopped. Never throws. */
export async function noteRunStopped(sessionId: string): Promise<void> {
  if (!sessionId) return;
  await redisService.getConnection().set(stoppedKey(sessionId), "1", "EX", STOPPED_TTL_SECONDS).catch(() => undefined);
}

/** Whether any of these runs was stopped. */
export async function anyRunStopped(sessionIds: string[]): Promise<boolean> {
  const redis = redisService.getConnection();
  for (const sessionId of sessionIds) {
    if (sessionId && (await redis.get(stoppedKey(sessionId)).catch(() => null))) return true;
  }
  return false;
}
