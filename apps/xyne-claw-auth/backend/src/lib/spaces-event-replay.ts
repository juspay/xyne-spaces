/**
 * Single use for Spaces event tokens (x-spaces-event) and bound delegation
 * tokens (x-spaces-delegation): each jti is accepted once.
 * Redis is shared across replicas; when it is unavailable, a per-replica map is
 * the fallback (same trade-off as the webhook signature replay check).
 */
import { redisService } from "../redis.js";

const EVENT_REPLAY_TTL_SEC = 900;
const seen = new Map<string, number>();

/** True the first time `jti` is seen, false on a replay. */
export async function claimEventJti(jti: string): Promise<boolean> {
  return claimOnce("spaces-event-replay", jti);
}

/** The same for delegation tokens (x-spaces-delegation) bound to one request. */
export async function claimDelegationJti(jti: string): Promise<boolean> {
  return claimOnce("spaces-delegation-replay", jti);
}

async function claimOnce(namespace: string, jti: string): Promise<boolean> {
  try {
    const set = await redisService.getConnection().set(`${namespace}:${jti}`, "1", "EX", EVENT_REPLAY_TTL_SEC, "NX");
    return set === "OK";
  } catch {
    const now = Date.now();
    const key = `${namespace}:${jti}`;
    for (const [k, t] of seen) if (now - t > EVENT_REPLAY_TTL_SEC * 1000) seen.delete(k);
    if (seen.has(key)) return false;
    seen.set(key, now);
    return true;
  }
}
