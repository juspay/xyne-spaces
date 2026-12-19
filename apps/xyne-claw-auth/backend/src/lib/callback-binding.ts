import { redisService } from "../redis.js";

/**
 * Which run a live result stream belongs to (run-stream's streamId, agent-chat's callbackId),
 * across pods. A result callback carries its run's token (requireResultToken), so it may land
 * only on that run's stream, not on another one whose id it learned.
 */
const key = (streamId: string) => `claw:result-stream:${streamId}`;

/** As long as a run's result is taken: its token's 6 h and the 24 h grace (session-tokens.ts). */
const BOUND_SECONDS = 31 * 3600;

/**
 * Before the run is dispatched: `streamId` is `sessionId`'s. Throws when Redis can't record it,
 * so the run doesn't start with a stream any run's result could land on.
 */
export async function bindResultStream(streamId: string, sessionId: string): Promise<void> {
  await redisService.getConnection().set(key(streamId), sessionId, "EX", BOUND_SECONDS);
}

/**
 * Whether a result for `sessionId` may go to `streamId`: one bound to another run may not.
 * Throws when Redis can't say, so the caller answers 503 and claw retries.
 */
export async function resultStreamIsRuns(streamId: string, sessionId: string): Promise<boolean> {
  const bound = await redisService.getConnection().get(key(streamId));
  return bound === null || bound === sessionId;
}
