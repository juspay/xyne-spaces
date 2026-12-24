/**
 * The build lock: one build per brain at a time (decided 2026-12-16).
 *
 * The lock is a Redis key holding the running batch's runId. It lapses BUILD_LOCK_SECONDS after the
 * build's last call, so a build that dies without spaces-brain-finish-build frees its brain; every
 * call of a live build renews it (keepBuildAlive).
 */
import { redisService } from '@/services/redisService';

const BUILD_LOCK_SECONDS = 20 * 60;

const buildKey = (ownerId: string) => `brain:build:${ownerId}`;

/** Take the lock for a new batch. False when another build holds it. */
export async function takeBuildLock(ownerId: string, runId: string): Promise<boolean> {
  return redisService.set(buildKey(ownerId), runId, BUILD_LOCK_SECONDS, true);
}

/** The runId of the batch holding the lock, or null when no build is running. */
export async function runningBuild(ownerId: string): Promise<string | null> {
  return redisService.get(buildKey(ownerId));
}

/** Release the lock, but only if `runId` still holds it (checked and deleted in one step). */
const RELEASE_IF_HELD = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
export async function releaseBuildLock(ownerId: string, runId: string): Promise<void> {
  await redisService.getClient().eval(RELEASE_IF_HELD, 1, buildKey(ownerId), runId);
}

/** A batch's lock is not renewed past this: any Brain call of the person renews it, and must not hold a dead batch open for good. */
const MAX_BATCH_MS = 3 * 60 * 60 * 1000;

/** Renew the lock while the build calls in (a no-op when no build holds it, or the batch is too old). */
export async function keepBuildAlive(ownerId: string): Promise<void> {
  const runId = await runningBuild(ownerId);
  const claimedAt = runId ? claimTimeOf(runId) : null;
  if (claimedAt === null || Date.now() - claimedAt > MAX_BATCH_MS) return;
  // EXPIRE only touches a key that exists, in one step: a lock released meanwhile stays released.
  await redisService.getClient().expire(buildKey(ownerId), BUILD_LOCK_SECONDS);
}

/** Count one more file written by this batch; returns how many it has written. */
export async function countBuildWrite(runId: string): Promise<number> {
  const key = `brain:writes:${runId}`;
  const count = await redisService.getClient().incr(key);
  if (count === 1) await redisService.getClient().expire(key, MAX_BATCH_MS / 1000);
  return count;
}

/** The claim time of a batch (`br_<ms base 36>_…`, brainWrites.ts claimBuild), or null for an id without one. */
export function claimTimeOf(runId: string): number | null {
  const match = /^br_([0-9a-z]+)_/.exec(runId);
  return match ? parseInt(match[1]!, 36) : null;
}

// ── What the running batch is doing now, for the card ("writing pages") ──

const activityKey = (ownerId: string) => `brain:activity:${ownerId}`;
const ACTIVITY_SECONDS = 30 * 60;

/** Record the running batch's current step. True when it changed (the card then updates). */
export async function setBuildActivity(ownerId: string, activity: string): Promise<boolean> {
  if ((await redisService.get(activityKey(ownerId))) === activity) return false;
  await redisService.set(activityKey(ownerId), activity, ACTIVITY_SECONDS);
  return true;
}

/** The running batch's current step, or null. */
export async function buildActivity(ownerId: string): Promise<string | null> {
  return redisService.get(activityKey(ownerId));
}

/** Forget the step (the batch ended). */
export async function clearBuildActivity(ownerId: string): Promise<void> {
  await redisService.del(activityKey(ownerId)).catch(() => undefined);
}
