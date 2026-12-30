import { randomUUID } from 'node:crypto';
import { redisService } from '@/services/redisService';
import { workflowTransitRequired } from '@/workflowsV2/encryption/workflowTransit';

/**
 * Claw runs Spaces has dispatched and not yet had a result for. A callback names its target in the
 * URL; its result is accepted only for a run recorded here at dispatch. Each run has its own record, whose one-time id travels in the callback
 * URL: a newer dispatch that claw refuses must not cancel the run already going.
 */

// Outlives a run that waits in claw's queue or is recovered there.
const RUN_TTL_SECONDS = 24 * 60 * 60;

/** Longer than one result takes to store; after a restart in the middle, it can be sent again. */
const BUSY_SECONDS = 300;

const CLAIM_LUA = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
else
  return 0
end`;

/** The runs of one callback route. `target` is what its URL names, always in the same order. */
export function dispatchedClawRuns(keyPrefix: string) {
  const key = (runId: string): string => `${keyPrefix}${runId}`;
  const save = async (runId: string, target: string[]): Promise<void> => {
    await redisService.set(key(runId), JSON.stringify(target), RUN_TTL_SECONDS);
  };
  return {
    /** Records a new run, before it is dispatched, and returns its id. */
    async register(...target: string[]): Promise<string> {
      const runId = randomUUID();
      await save(runId, target);
      return runId;
    },
    /** `register`, with the workspace the run belongs to (`workspaceOf`). Its answer comes back encrypted only. */
    async registerIn(workspaceId: string, ...target: string[]): Promise<string> {
      if (!workflowTransitRequired()) throw new Error('An agent step needs encryption, which is switched off here.');
      const runId = randomUUID();
      await redisService.set(`${key(runId)}:workspace`, workspaceId, RUN_TTL_SECONDS);
      await save(runId, target);
      return runId;
    },
    /** The workspace recorded for a run that waits for this target's result; null for any other. */
    async workspaceOf(runId: string, ...target: string[]): Promise<string | null> {
      if ((await redisService.get(key(runId))) !== JSON.stringify(target)) return null;
      return redisService.get(`${key(runId)}:workspace`);
    },
    /** Whether this run was dispatched for this target and has no result yet. */
    async isPending(runId: string, ...target: string[]): Promise<boolean> {
      return (await redisService.get(key(runId))) === JSON.stringify(target);
    },
    /** Takes a pending run for its result; true for one caller only. */
    async claim(runId: string, ...target: string[]): Promise<boolean> {
      return (await redisService.getClient().eval(CLAIM_LUA, 1, key(runId), JSON.stringify(target))) === 1;
    },
    /** Runs `take` as the only one that handles this run's result; null while another does. */
    async alone<T>(runId: string, take: () => Promise<T>): Promise<{ value: T } | null> {
      const busy = `${key(runId)}:busy`;
      if ((await redisService.getClient().set(busy, '1', 'EX', BUSY_SECONDS, 'NX')) !== 'OK') return null;
      try {
        return { value: await take() };
      } finally {
        await redisService.getClient().del(busy).catch(() => undefined);
      }
    },
    /** Puts a claimed run back when its result could not be stored, so it can be sent again. */
    release: (runId: string, ...target: string[]): Promise<void> => save(runId, target),
  };
}
