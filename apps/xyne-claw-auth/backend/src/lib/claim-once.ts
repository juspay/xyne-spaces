/**
 * Single use across replicas: the first caller to claim `key` gets "fresh", every later one within
 * `ttlSeconds` "replay". Only Redis can say, as every replica shares it: "unavailable" when it
 * can't, and the caller answers 503.
 */
import { redisService } from "../redis.js";
import { errMsg } from "./errors.js";
import { createLogger } from "../logger.js";

const log = createLogger("claim-once");

/** While Redis is down its client queues commands and retries for ever: stop waiting after this. */
export const CLAIM_TIMEOUT_MS = 2_000;

export type Claim = "fresh" | "replay" | "unavailable";

export async function claimOnce(key: string, ttlSeconds: number): Promise<Claim> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const set = await Promise.race([
      redisService.getConnection().set(key, "1", "EX", ttlSeconds, "NX"),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer in ${CLAIM_TIMEOUT_MS} ms`)), CLAIM_TIMEOUT_MS);
      }),
    ]);
    return set === "OK" ? "fresh" : "replay";
  } catch (err) {
    log.error(`[claim-once] Redis can't answer for ${key.split(":")[0]}: ${errMsg(err)}`);
    return "unavailable";
  } finally {
    clearTimeout(timer);
  }
}
