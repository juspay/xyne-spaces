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
const CLAIM_TIMEOUT_MS = 2_000;
const RETRY_GAP_MS = 1_000;

export type Claim = "fresh" | "replay" | "unavailable";

/** `waitMs`: how long the caller can wait for a Redis that is down or answers with an error. */
export async function claimOnce(key: string, ttlSeconds: number, waitMs = CLAIM_TIMEOUT_MS): Promise<Claim> {
  const until = Date.now() + waitMs;
  for (;;) {
    let timer: NodeJS.Timeout | undefined;
    try {
      const set = await Promise.race([
        redisService.getConnection().set(key, "1", "EX", ttlSeconds, "NX"),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`no answer in ${waitMs} ms`)), until - Date.now());
        }),
      ]);
      return set === "OK" ? "fresh" : "replay";
    } catch (err) {
      // An error answer claimed nothing, so the same key can be tried again. A command still
      // waiting is never sent twice: it uses up the whole wait.
      if (waitMs > CLAIM_TIMEOUT_MS && Date.now() + RETRY_GAP_MS < until) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_GAP_MS));
        continue;
      }
      log.error(`[claim-once] Redis can't answer for ${key.split(":")[0]}: ${errMsg(err)}`);
      return "unavailable";
    } finally {
      clearTimeout(timer);
    }
  }
}
