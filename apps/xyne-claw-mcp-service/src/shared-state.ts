/**
 * What the service's pods share, through Redis when REDIS_HOST is set: which assertions were used,
 * and closes, so one sent to any pod reaches the sessions of all. Without Redis both stay in this
 * process, which is right for a single pod only.
 *
 * Keys and the channel start with `claw-mcp:`, so its Redis user can be limited to them.
 */
import { randomUUID } from "node:crypto";
import { Redis, type RedisOptions } from "ioredis";
import { redisConnectionOptions } from "@xyne/redis-iam";
import { createLogger } from "xyne-claw-shared";
import { errorForLog } from "xyne-claw-shared/log-fields";
import { matchForLog } from "xyne-claw-shared/log-values";

const log = createLogger("mcp-shared-state");

const KEY_PREFIX = "claw-mcp:assertion:";
const CLOSE_CHANNEL = "claw-mcp:close";
/** A Redis that is down queues commands for ever: answer "unavailable" after this. */
const COMMAND_TIMEOUT_MS = 2_000;

export type Claim = "fresh" | "replay" | "unavailable";
/** Takes an id once within `ttlMs`. */
export type ClaimOnce = (id: string, ttlMs: number) => Promise<Claim>;
/** Sessions to close: by key or prefix, or by server type (every session without one). */
export type CloseMessage = { evict: { scopedKeys: string[]; prefixes: string[] } } | { restart: { serverType?: string } };

export interface SharedState {
  claimOnce: ClaimOnce;
  /** Ask the other pods to close these too. Throws when they can't be told. */
  announceClose(message: CloseMessage): Promise<void>;
  /** `close` runs for each close another pod announced. */
  onClose(close: (message: CloseMessage) => Promise<unknown>): void;
  stop(): void;
}

export function memoryClaimOnce(): ClaimOnce {
  const seen = new Map<string, number>();
  return async (id, ttlMs) => {
    const now = Date.now();
    if (seen.size > 10_000) for (const [k, expiresAt] of seen) if (expiresAt <= now) seen.delete(k);
    if ((seen.get(id) ?? 0) > now) return "replay";
    seen.set(id, now + ttlMs);
    return "fresh";
  };
}

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string" && s !== "");

/** A message from the channel; null when it isn't one, so nothing malformed closes every session. */
export function parseClose(raw: string): { from: string; message: CloseMessage } | null {
  try {
    const { from, evict, restart } = JSON.parse(raw) as { from?: unknown; evict?: Record<string, unknown>; restart?: Record<string, unknown> };
    if (typeof from !== "string") return null;
    if (evict && isStrings(evict["scopedKeys"]) && isStrings(evict["prefixes"])) {
      return { from, message: { evict: { scopedKeys: evict["scopedKeys"], prefixes: evict["prefixes"] } } };
    }
    if (!restart || typeof restart !== "object") return null;
    const serverType = restart["serverType"];
    if (serverType === undefined) return { from, message: { restart: {} } };
    return typeof serverType === "string" && serverType ? { from, message: { restart: { serverType } } } : null;
  } catch {
    return null;
  }
}

/** An error for the log: of Redis's own replies the code they start with (WRONGPASS, NOAUTH), or that it has too many clients. */
export const redisError = (err: unknown): string => (err instanceof Error && err.name === "ReplyError" ? matchForLog(err.message, /^(?:ERR max number of clients|[A-Z]{3,16}(?= ))/) : errorForLog(err));

/** What the login with an access token logs: it hands over whole sentences, an error's text in the second. */
const iamLog = {
  info: () => log.info("[redis] auth: IAM access token (Valkey)"),
  error: (text: string) => log.error(`[redis] failed to fetch IAM access token: ${errorForLog(text)} ${matchForLog(text, /no access token\b(?: after| or)?|invalid_grant|A (?:Forbidden|Not Found) error|Could not refresh access token/)}`),
};

/** The connection settings, as the other claw services name them; null without REDIS_HOST. */
export function redisOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): RedisOptions | null {
  const host = env["REDIS_HOST"]?.trim();
  if (!host) return null;
  const iamAuth = env["REDIS_IAM_AUTH"] === "true";
  const connection = redisConnectionOptions(
    {
      host,
      port: Number(env["REDIS_PORT"] || 6379),
      tls: /^(1|true)$/i.test(env["REDIS_TLS"] ?? ""),
      password: env["REDIS_PASSWORD"],
      iamAuth,
      tlsCa: env["REDIS_TLS_CA"],
    },
    Redis,
    iamLog,
  );
  return {
    ...connection,
    ...(!iamAuth && env["REDIS_USERNAME"] ? { username: env["REDIS_USERNAME"] } : {}),
    maxRetriesPerRequest: null,
    retryStrategy: (times) => Math.min(times * 200, 5_000),
    reconnectOnError: (err) => /READONLY/.test(err.message),
  };
}

type Connection = Pick<Redis, "set" | "get" | "publish" | "subscribe" | "on" | "disconnect">;

export function redisSharedState(commands: Connection, subscriber: Connection): SharedState {
  const self = randomUUID();
  for (const [name, conn] of [["commands", commands], ["subscriber", subscriber]] as const) {
    conn.on("error", (err: Error) => log.error(`[redis] ${name}: ${redisError(err)}`));
  }
  return {
    async claimOnce(id, ttlMs) {
      const mine = randomUUID();
      const key = `${KEY_PREFIX}${id}`;
      try {
        if ((await commands.set(key, mine, "PX", ttlMs, "NX")) === "OK") return "fresh";
        // The client sends a command again after a dropped connection: our own value is our claim.
        return (await commands.get(key)) === mine ? "fresh" : "replay";
      } catch (err) {
        log.error(`[redis] can't check an assertion: ${redisError(err)}`);
        return "unavailable";
      }
    },
    async announceClose(message) {
      await commands.publish(CLOSE_CHANNEL, JSON.stringify({ from: self, ...message }));
    },
    onClose(close) {
      subscriber.on("message", (_channel: string, raw: string) => {
        const got = parseClose(raw);
        if (!got) return void log.warn("[redis] ignored a malformed close message");
        if (got.from === self) return; // done here already
        close(got.message).catch((err: unknown) => log.warn(`[redis] close failed: ${redisError(err)}`));
      });
      // Subscribed again by the client after a reconnect. A close sent meanwhile is missed: that
      // session is only reused with the same credentials, and ends when idle.
      subscriber.subscribe(CLOSE_CHANNEL).catch((err: unknown) => log.error(`[redis] can't listen for closes: ${redisError(err)}`));
    },
    stop() {
      commands.disconnect();
      subscriber.disconnect();
    },
  };
}

export function localSharedState(): SharedState {
  return { claimOnce: memoryClaimOnce(), announceClose: async () => {}, onClose: () => {}, stop: () => {} };
}

export function sharedStateFromEnv(env: NodeJS.ProcessEnv = process.env): SharedState {
  const options = redisOptionsFromEnv(env);
  if (!options) {
    log.warn("[mcp-service] REDIS_HOST is not set: used assertions and session closes are this pod's own; run a single pod");
    return localSharedState();
  }
  return redisSharedState(new Redis({ ...options, commandTimeout: COMMAND_TIMEOUT_MS }), new Redis(options));
}
