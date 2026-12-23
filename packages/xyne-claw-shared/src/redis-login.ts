/**
 * How the Claw services connect to Redis.
 *
 *   REDIS_HOST / REDIS_PORT   the server; no REDIS_HOST: no Redis
 *   REDIS_IAM_AUTH            "true": log in with this pod's Google access token. Unset: no login,
 *                             for a local server
 *   REDIS_USERNAME            with IAM: the pod's service account email
 *   REDIS_TLS                 "true" for TLS; needed with IAM, as the token is sent to the server
 *   REDIS_TLS_CA              PEM: the server's CA; needed with IAM. Unset: the public roots
 *
 * Passwords aren't supported: a service with REDIS_PASSWORD set doesn't start.
 *
 * A token is valid for an hour and the server checks it only at login. `startRedisLogin` gets the
 * first one and keeps it fresh; a client from `connectRedis` reads it again at every reconnect.
 */
import { GoogleAuth } from "google-auth-library";
import { Redis, type RedisOptions } from "ioredis";
import { createLogger } from "./logger.js";

const log = createLogger("redis-login");

type Env = NodeJS.ProcessEnv;
const on = (value: string | undefined): boolean => /^(1|true)$/i.test(value?.trim() ?? "");

/** Google hands out the same token until about five minutes before it expires: ask often. */
const REFRESH_MS = 60_000;
const START_TIMEOUT_MS = 60_000;
const START_RETRY_MS = 2_000;

let token: string | undefined;
let timer: NodeJS.Timeout | undefined;
const watchers = new Set<(token: string) => void>();

/** The connection settings; null without REDIS_HOST. Throws when the IAM ones don't fit together. */
export function redisOptionsFromEnv(env: Env = process.env): RedisOptions | null {
  const host = env["REDIS_HOST"]?.trim();
  if (!host) return null;
  const username = env["REDIS_USERNAME"]?.trim();
  const ca = env["REDIS_TLS_CA"]?.replaceAll("\\n", "\n").trim();
  const iam = on(env["REDIS_IAM_AUTH"]);
  if (env["REDIS_PASSWORD"]) throw new Error("REDIS_PASSWORD isn't supported: use REDIS_IAM_AUTH");
  if (iam && (!username || !on(env["REDIS_TLS"]) || !ca)) throw new Error("REDIS_IAM_AUTH needs REDIS_USERNAME, REDIS_TLS and REDIS_TLS_CA");
  return {
    host,
    port: Number(env["REDIS_PORT"] || 6379),
    ...(iam ? { username, password: token } : {}),
    ...(on(env["REDIS_TLS"]) ? { tls: ca ? { ca } : {} } : {}),
  };
}

class IamRedis extends Redis {
  constructor(options: RedisOptions) {
    super({ ...options, password: token });
    // ioredis reads options.password each time it connects.
    Object.defineProperty(this.options, "password", { get: () => token, enumerable: true, configurable: true });
  }

  override duplicate(override?: Partial<RedisOptions>): Redis {
    return new IamRedis({ ...this.options, ...override });
  }
}

/** A client; with IAM, one that logs in with the current token at every connect, as its duplicates do. */
export function connectRedis(options: RedisOptions, env: Env = process.env): Redis {
  if (!on(env["REDIS_IAM_AUTH"])) return new Redis(options);
  if (!token) throw new Error("startRedisLogin() must finish before the first Redis connection");
  return new IamRedis(options);
}

/** `watch` runs with each new token (for a client in a worker thread). */
export function onRedisToken(watch: (token: string) => void): void {
  watchers.add(watch);
}

const googleToken = (): (() => Promise<string | null | undefined>) => {
  const auth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/cloud-platform"] });
  return () => auth.getAccessToken();
};

/** Call at boot, before the first connection: gets the token and keeps it fresh. Nothing to do without IAM. */
export async function startRedisLogin(env: Env = process.env, getToken = googleToken()): Promise<void> {
  // Reads the settings even without IAM, so wrong ones stop the service at boot.
  if (!redisOptionsFromEnv(env) || !on(env["REDIS_IAM_AUTH"])) return;
  const refresh = async (): Promise<void> => {
    const next = await getToken();
    if (!next) throw new Error("no access token");
    if (next === token) return;
    token = next;
    for (const watch of watchers) watch(next);
  };
  // The metadata server can take a few seconds to answer in a new pod.
  const until = Date.now() + START_TIMEOUT_MS;
  for (;;) {
    try {
      await refresh();
      break;
    } catch (err) {
      if (Date.now() >= until) throw err;
      log.warn(`[redis] no login token yet: ${err instanceof Error ? err.message : String(err)}`);
      await new Promise((resolve) => setTimeout(resolve, START_RETRY_MS));
    }
  }
  clearInterval(timer);
  timer = setInterval(() => {
    refresh().catch((err: unknown) => log.error(`[redis] login token not renewed: ${err instanceof Error ? err.message : String(err)}`));
  }, REFRESH_MS);
  timer.unref();
}
