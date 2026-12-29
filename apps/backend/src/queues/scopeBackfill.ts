/**
 * Scope tokens for jobs queued before jobs carried them. A job is refused when it runs without a token
 * (queues/jobScopeHooks.ts), so every job still waiting from before is given the token it would be queued with
 * now: `{ wid, sub: 'job:<queue>', parent }` for the parent its data names (`parentOf`), in that parent's
 * workspace. A job for a row already deleted (`gone`) is left without one: its workspace is only ever the one it is
 * queued from, and there is none here. The backend's API pods run it once at startup (they hold the signing key); it
 * is idempotent, so every pod running it is harmless.
 *
 * Remove one release after the deploy that started queuing tokens: no job from before will be left by then.
 */
import Bull from 'bull';
import pLimit from 'p-limit';
import { canMintScopeTokens, mintScopeToken } from '@/services/encryption/scopeToken';
import { formatParent, workspaceOfParent, type Parent } from '@/services/scopeParent';
import { logger } from '@/utils/logger';
import { JOB_PARENT_FIELD, JOB_SCOPE_FIELD } from './jobScopeHooks';
import { QUEUES, type JobParent, type QueueDef } from './registry';

const TAG = '[SCOPE-BACKFILL]';

/** The jobs that have not run yet. A repeatable job's next run waits as a delayed job. */
const STATES: Bull.JobStatus[] = ['waiting', 'delayed', 'paused'];
const PAGE_SIZE = 500;
const CONCURRENCY = 8;

/** The part of a Bull job the backfill uses. */
export type BackfillJob = { id: Bull.JobId; data: unknown; update(data: unknown): Promise<unknown> };
/** The part of a Bull queue the backfill uses. */
export type BackfillQueue = {
  getJobs(types: Bull.JobStatus[], start?: number, end?: number, asc?: boolean): Promise<Array<BackfillJob | null>>;
  close(): Promise<unknown>;
};

export type BackfillCounts = { queue: string; updated: number; alreadyScoped: number; skipped: number; failed: number };

/** A producer-only handle on `name`, on the Redis every queue uses (it processes nothing). */
async function openBullQueue(name: string): Promise<BackfillQueue> {
  const { redisService } = await import('@/services/redisService');
  return new Bull(name, { redis: redisService.getRedisConfig() }) as unknown as BackfillQueue;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && !Buffer.isBuffer(v);

/** The token a job on `def` with `data` would be queued with now (same claims as jobScopeHooks signs), or why it gets none. */
async function tokenFor(def: QueueDef, data: Record<string, unknown>): Promise<{ token: string; parent: Parent } | { skip: string }> {
  let named: JobParent;
  try {
    named = def.parentOf(data);
  } catch (error) {
    return { skip: `names no parent: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!named?.kind || !named.id) return { skip: 'names no parent' };
  const { gone, ...parent } = named;
  if (gone) return { skip: `${formatParent(parent)} is already deleted: no workspace to sign for` };
  const wid = await workspaceOfParent(parent);
  if (!wid) return { skip: `${formatParent(parent)} is in no workspace` };
  return { token: mintScopeToken({ wid, sub: `job:${def.name}`, parent }), parent };
}

/** Gives every job of `def` without a token one. Never throws: what fails is counted and logged. */
async function backfillQueue(def: QueueDef, openQueue: (name: string) => Promise<BackfillQueue>): Promise<BackfillCounts> {
  const counts: BackfillCounts = { queue: def.name, updated: 0, alreadyScoped: 0, skipped: 0, failed: 0 };
  let queue: BackfillQueue | undefined;
  try {
    queue = await openQueue(def.name);
    const limit = pLimit(CONCURRENCY);
    for (const state of STATES) {
      // Updating a job's data does not move it, so the pages stay put (jobs that start running meanwhile are gone).
      for (let start = 0; ; start += PAGE_SIZE) {
        const jobs = await queue.getJobs([state], start, start + PAGE_SIZE - 1, true);
        await Promise.all(
          jobs.map((job) =>
            limit(async () => {
              if (!job) return;
              if (isPlainObject(job.data) && typeof job.data[JOB_SCOPE_FIELD] === 'string' && job.data[JOB_SCOPE_FIELD]) {
                counts.alreadyScoped += 1;
                return;
              }
              try {
                if (!isPlainObject(job.data)) {
                  counts.skipped += 1;
                  logger.warn(`${TAG} job data is not an object: left as is`, { queue: def.name, jobId: String(job.id) });
                  return;
                }
                const { [JOB_SCOPE_FIELD]: _token, [JOB_PARENT_FIELD]: _parent, ...rest } = job.data;
                const found = await tokenFor(def, rest);
                if ('skip' in found) {
                  counts.skipped += 1;
                  logger.warn(`${TAG} job left without a scope token: ${found.skip}`, { queue: def.name, jobId: String(job.id) });
                  return;
                }
                await job.update({ ...rest, [JOB_SCOPE_FIELD]: found.token, [JOB_PARENT_FIELD]: formatParent(found.parent) });
                counts.updated += 1;
              } catch (error) {
                counts.failed += 1;
                logger.warn(`${TAG} job could not be given a scope token`, { queue: def.name, jobId: String(job.id), error: error instanceof Error ? error.message : String(error) });
              }
            }),
          ),
        );
        if (jobs.length < PAGE_SIZE) break;
      }
    }
  } catch (error) {
    counts.failed += 1;
    logger.error(`${TAG} queue could not be read`, { queue: def.name, error: error instanceof Error ? error.message : String(error) });
  } finally {
    await queue?.close().catch(() => undefined);
  }
  const touched = counts.updated + counts.skipped + counts.failed;
  if (touched > 0) logger.info(`${TAG} queue done`, counts);
  return counts;
}

/**
 * Gives every waiting, delayed and paused job of every declared queue (queues/registry.ts) that has no scope token
 * the one it would be queued with now. Jobs that have one are left alone. Does nothing where this process cannot
 * sign. Never throws; returns the counts per queue.
 */
export async function backfillJobScopes(
  options: { queues?: readonly QueueDef[]; openQueue?: (name: string) => Promise<BackfillQueue> } = {},
): Promise<BackfillCounts[]> {
  try {
    if (!canMintScopeTokens()) return [];
    const { queues = QUEUES, openQueue = openBullQueue } = options;
    const results: BackfillCounts[] = [];
    // One queue at a time: each opens its own Redis connections.
    for (const def of queues) results.push(await backfillQueue(def, openQueue));
    const total = results.reduce((sum, c) => sum + c.updated, 0);
    logger.info(`${TAG} done: ${total} job(s) given a scope token`, { queues: results.length });
    return results;
  } catch (error) {
    logger.error(`${TAG} failed`, { error: error instanceof Error ? error.message : String(error) });
    return [];
  }
}
