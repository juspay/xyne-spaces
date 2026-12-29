import { Redis } from "ioredis";
import { redisConnectionOptions as sharedRedisConnectionOptions, type RedisConnectionOptions } from "@xyne/redis-iam";
import { createLogger } from "./logger.js";

export type { RedisConnectionOptions };

const log = createLogger("redis");

/** Connection settings from the REDIS_* env vars; null when REDIS_HOST is unset. */
export function redisConnectionOptions(env: NodeJS.ProcessEnv = process.env): RedisConnectionOptions | null {
  const host = env["REDIS_HOST"];
  if (!host) return null;

  return sharedRedisConnectionOptions(
    {
      host,
      port: Number(env["REDIS_PORT"] ?? 6379),
      tls: env["REDIS_TLS"] === "true" || env["REDIS_TLS"] === "1",
      password: env["REDIS_PASSWORD"],
      iamAuth: env["REDIS_IAM_AUTH"] === "true",
      tlsCa: env["REDIS_TLS_CA"],
    },
    Redis,
    log,
  );
}
