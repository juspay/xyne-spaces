import { randomUUID } from 'node:crypto';
import { redisService } from '@/services/redisService';

/**
 * The auto-draft runs Spaces has dispatched and not yet had a result for. The callback names its
 * conversation and channel in the URL, and claw-auth's assertion proves only who is calling, so a
 * result is accepted only for a run recorded here at dispatch. Each run has its own record: a newer
 * dispatch that claw refuses must not cancel the run already drafting.
 */

const KEY_PREFIX = 'autodraft:run:';
// Outlives a run that waits in claw's queue or is recovered there.
const RUN_TTL_SECONDS = 24 * 60 * 60;

const CLAIM_LUA = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
else
  return 0
end`;

interface AutoDraftRunRef {
  conversationId: string;
  channelId: string;
  runId: string;
}

const key = (runId: string): string => `${KEY_PREFIX}${runId}`;
const value = (conversationId: string, channelId: string): string => JSON.stringify([conversationId, channelId]);

/** Records a new run, before it is dispatched, and returns the callback path that answers it. */
export async function registerAutoDraftRun(conversationId: string, channelId: string): Promise<string> {
  const runId = randomUUID();
  await redisService.set(key(runId), value(conversationId, channelId), RUN_TTL_SECONDS);
  return `/api/internal/email/autodraft-callback/${encodeURIComponent(conversationId)}/${encodeURIComponent(channelId)}?runId=${runId}`;
}

/** Whether this run was dispatched for this conversation and channel and has no result yet. */
export async function isAutoDraftRunPending(run: AutoDraftRunRef): Promise<boolean> {
  return (await redisService.get(key(run.runId))) === value(run.conversationId, run.channelId);
}

/** Takes a pending run for its result; true for one caller only. */
export async function claimAutoDraftRun(run: AutoDraftRunRef): Promise<boolean> {
  const claimed = await redisService.getClient().eval(CLAIM_LUA, 1, key(run.runId), value(run.conversationId, run.channelId));
  return claimed === 1;
}
