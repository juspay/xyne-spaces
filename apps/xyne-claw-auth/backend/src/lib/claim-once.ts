/**
 * Single use across replicas: the first caller to claim `key` gets "fresh", every later one within
 * `ttlSeconds` "replay". Only Redis can say, as every replica shares it: "unavailable" when it
 * can't, and the caller answers 503.
 */
import { randomUUID } from "node:crypto";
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
  const mine = randomUUID();
  // The client sends a command again when the connection dropped before its answer, and an error
  // is tried again below: a key that already holds this call's own value was claimed by it.
  const claim = async (): Promise<Claim> => {
    const redis = redisService.getConnection();
    if ((await redis.set(key, mine, "EX", ttlSeconds, "NX")) === "OK") return "fresh";
    return (await redis.get(key)) === mine ? "fresh" : "replay";
  };
  for (;;) {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        claim(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`no answer in ${waitMs} ms`)), until - Date.now());
        }),
      ]);
    } catch (err) {
      // Only an error answer leaves time for this: a command still waiting uses up the whole wait.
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
