import { Worker } from "node:worker_threads";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { metric } from "./metrics.js";
import { createLogger } from "./logger.js";
import { redisConnectionOptions } from "./redis.js";
import {
  OWNERSHIP_REFRESH_INTERVAL_MS,
  OWNERSHIP_REFRESH_SCRIPT,
  OWNERSHIP_TTL_SECONDS,
  OWNER_KEY_PREFIX,
  POD_ALIVE_REFRESH_INTERVAL_MS,
  POD_ALIVE_TTL_SECONDS,
  handleOwnershipLoss,
  podAliveKey,
  podName,
  setOwnershipRefreshPort,
} from "./run-ownership.js";

const log = createLogger("loop-watchdog");

export interface WatchdogConfig {
  enabled: boolean;
  stallMs: number;
  profileMs: number;
}

const DEFAULT_STALL_MS = 10_000;
const DEFAULT_PROFILE_MS = 8_000;

export type WatchdogPhase = "armed" | "capturing" | "cooldown";

export interface WatchdogState {
  phase: WatchdogPhase;
  lastCaptureAt: number;
}

export const REARM_AGE_MS = 2_000;

export function nextWatchdogAction(
  state: WatchdogState,
  heartbeatAgeMs: number,
  stallMs: number,
): "capture" | "rearm" | "none" {
  if (state.phase === "capturing") return "none";
  if (state.phase === "cooldown") return heartbeatAgeMs < REARM_AGE_MS ? "rearm" : "none";
  return heartbeatAgeMs > stallMs ? "capture" : "none";
}

export const NATIVE_BLOCK_IDLE_RATIO = 0.8;

export type BlockedIn = "javascript" | "native-or-syscall" | "unknown";

export function classifyBlockedIn(totalSamples: number, idleSamples: number): BlockedIn {
  if (totalSamples === 0) return "unknown";
  return idleSamples / totalSamples >= NATIVE_BLOCK_IDLE_RATIO ? "native-or-syscall" : "javascript";
}

export function bucketStallMs(ms: number): string {
  if (ms < 15_000) return "10s";
  if (ms < 30_000) return "15s";
  if (ms < 60_000) return "30s";
  if (ms < 120_000) return "60s";
  if (ms < 300_000) return "120s";
  return "300s+";
}

export function readWatchdogConfig(env: NodeJS.ProcessEnv = process.env): WatchdogConfig {
  const num = (raw: string | undefined, fallback: number): number => {
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  return {
    enabled: env["LOOP_WATCHDOG_ENABLED"] !== "0",
    stallMs: num(env["LOOP_WATCHDOG_STALL_MS"], DEFAULT_STALL_MS),
    profileMs: num(env["LOOP_WATCHDOG_PROFILE_MS"], DEFAULT_PROFILE_MS),
  };
}

const WORKER_SOURCE = String.raw`
const { workerData, parentPort } = require("node:worker_threads");
const inspector = require("node:inspector");

const { sab, stallMs, profileMs, rearmAgeMs, idleRatio, redis } = workerData;
const clock = new BigInt64Array(sab);
setInterval(() => {}, 1000);

let redisClient = null;
const owned = new Map();

function connectRedis() {
  if (!redis || !redis.modulePath || !redis.options) return null;
  try {
    const mod = require(redis.modulePath);
    const Ctor = mod.Redis || mod.default || mod;
    if (redis.iam) {
      // Valkey IAM auth: the same hook the main thread installs (@xyne/redis-iam).
      require(redis.iam.modulePath).installRedisIamAuth(Ctor, {
        tlsCa: redis.iam.tlsCa,
        onTokenError: (err) => {
          try { console.error("[loop-watchdog] failed to fetch IAM access token: " + String(err && err.message)); } catch {}
        },
      });
    }
    const client = new Ctor(redis.options);
    client.on("error", () => {});
    return client;
  } catch (err) {
    try { console.error("[loop-watchdog] redis unavailable in worker: " + String(err && err.message)); } catch {}
    return null;
  }
}

function startRedisDuties() {
  redisClient = connectRedis();
  if (!redisClient) return;

  const touchAlive = () => {
    try {
      redisClient.set(redis.podAliveKey, String(Date.now()), "EX", redis.podAliveTtlSeconds).catch(() => {});
    } catch {}
  };
  touchAlive();
  setInterval(touchAlive, redis.podAliveIntervalMs);

  setInterval(() => {
    if (owned.size === 0) return;
    const entries = [...owned.entries()];
    try {
      const pipeline = redisClient.pipeline();
      for (const [sessionId, ownerToken] of entries) {
        pipeline.eval(redis.refreshScript, 1, redis.ownerKeyPrefix + sessionId, ownerToken, String(redis.ownershipTtlSeconds));
      }
      pipeline
        .exec()
        .then((results) => {
          if (!results) return;
          for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            const result = results[i];
            if (!entry || !result) continue;
            if (result[0]) continue;
            if (Number(result[1]) === 1) continue;
            if (owned.get(entry[0]) !== entry[1]) continue;
            owned.delete(entry[0]);
            try { parentPort.postMessage({ type: "lost", sessionId: entry[0], ownerToken: entry[1] }); } catch {}
          }
        })
        .catch(() => {});
    } catch {}
  }, redis.ownershipIntervalMs);

  if (parentPort) {
    parentPort.on("message", (msg) => {
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "own" && msg.sessionId && msg.ownerToken) owned.set(msg.sessionId, msg.ownerToken);
      else if (msg.type === "release" && msg.sessionId) owned.delete(msg.sessionId);
    });
    try { parentPort.postMessage({ type: "ownership-ready" }); } catch {}
  }
}

startRedisDuties();

let phase = "armed";
let stallStartedAt = 0;

// Where the main thread was, by the profile's samples: function, file and line only.
function summarize(profile) {
  let total = 0;
  let idle = 0;
  const hits = new Map();
  for (const n of profile.nodes) {
    if (!n.hitCount) continue;
    total += n.hitCount;
    const fn = n.callFrame.functionName || "(anonymous)";
    if (fn === "(idle)" || fn === "(program)") idle += n.hitCount;
    const url = n.callFrame.url;
    // Where the function starts. The column too: tsx puts a module's code on one line.
    const at = ":" + (n.callFrame.lineNumber + 1) + ":" + (n.callFrame.columnNumber + 1);
    const file = /^(?:file:|node:|\/)/.test(url) ? url.split("/").slice(-2).join("/") + at : url ? "eval" : "";
    const frame = (fn + (file ? " " + file : "")).replace(/\s+/g, " ").slice(0, 160);
    hits.set(frame, (hits.get(frame) || 0) + n.hitCount);
  }
  const top = [...hits].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const blockedIn = total === 0 ? "unknown" : idle / total >= idleRatio ? "native-or-syscall" : "javascript";
  return "blockedIn=" + blockedIn + " top=[" + top.map(([frame, n]) => frame + " " + Math.round((100 * n) / total) + "%").join("; ") + "]";
}

function finish(ageMs, summary) {
  phase = "cooldown";
  try {
    console.error("[loop-watchdog] stall detected ageMs=" + ageMs + " " + summary);
  } catch {}
}

// A short CPU profile of the main thread, kept in memory: only its summary is logged.
function capture(ageMs) {
  phase = "capturing";
  let session;
  const bail = (stage, err) => {
    try { session.disconnect(); } catch {}
    finish(ageMs, "blockedIn=unknown profile failed at " + stage + ": " + String(err && err.message));
  };
  try {
    session = new inspector.Session();
    session.connectToMainThread();
    session.post("Profiler.enable", (e1) => {
      if (e1) return bail("enable", e1);
      session.post("Profiler.start", (e2) => {
        if (e2) return bail("start", e2);
        setTimeout(() => {
          session.post("Profiler.stop", (e3, res) => {
            if (e3 || !res || !res.profile) return bail("stop", e3 || new Error("empty profile"));
            try { session.disconnect(); } catch {}
            finish(ageMs, summarize(res.profile));
          });
        }, profileMs);
      });
    });
  } catch (err) {
    bail("connect", err);
  }
}

setInterval(() => {
  try {
    const last = Number(Atomics.load(clock, 0));
    if (last === 0) return;
    const ageMs = Date.now() - last;
    if (phase === "capturing") return;
    if (phase === "cooldown") {
      if (ageMs < rearmAgeMs) {
        phase = "armed";
        if (stallStartedAt) {
          try { console.error("[loop-watchdog] loop resumed after " + (Date.now() - stallStartedAt) + "ms"); } catch {}
          stallStartedAt = 0;
        }
      }
      return;
    }
    if (ageMs > stallMs) {
      stallStartedAt = last;
      capture(ageMs);
    }
  } catch {}
}, 1000);
`;

export interface WatchdogRedisConfig {
  modulePath: string;
  iam?: { modulePath: string; tlsCa: string | undefined } | undefined;
  options: Record<string, unknown>;
  podAliveKey: string;
  podAliveTtlSeconds: number;
  podAliveIntervalMs: number;
  ownerKeyPrefix: string;
  ownershipTtlSeconds: number;
  ownershipIntervalMs: number;
  refreshScript: string;
}

export function redisWorkerConfig(env: NodeJS.ProcessEnv = process.env): WatchdogRedisConfig | null {
  const connection = redisConnectionOptions(env);
  if (!connection) return null;
  let modulePath: string;
  let iam: WatchdogRedisConfig["iam"];
  // The bundle has both modules in one file (watchdog-redis.ts).
  const resolve = (name: string): string =>
    process.env.XYNE_BUNDLED === "1" ? fileURLToPath(new URL("./watchdog-redis.mjs", import.meta.url)) : createRequire(import.meta.url).resolve(name);
  try {
    modulePath = resolve("ioredis");
    if (env["REDIS_IAM_AUTH"] === "true") {
      iam = {
        modulePath: resolve("@xyne/redis-iam"),
        tlsCa: env["REDIS_TLS_CA"],
      };
    }
  } catch {
    return null;
  }
  return {
    modulePath,
    iam,
    options: {
      ...connection,
      connectTimeout: 3_000,
      maxRetriesPerRequest: 1,
    },
    podAliveKey: podAliveKey(podName()),
    podAliveTtlSeconds: POD_ALIVE_TTL_SECONDS,
    podAliveIntervalMs: POD_ALIVE_REFRESH_INTERVAL_MS,
    ownerKeyPrefix: OWNER_KEY_PREFIX,
    ownershipTtlSeconds: OWNERSHIP_TTL_SECONDS,
    ownershipIntervalMs: OWNERSHIP_REFRESH_INTERVAL_MS,
    refreshScript: OWNERSHIP_REFRESH_SCRIPT,
  };
}

let started = false;
let worker: Worker | null = null;
let heartbeatTimer: NodeJS.Timeout | null = null;

export function startLoopWatchdog(): void {
  if (started) return;
  started = true;
  try {
    const cfg = readWatchdogConfig();
    if (!cfg.enabled) {
      log.info("[loop-watchdog] disabled via LOOP_WATCHDOG_ENABLED=0");
      return;
    }

    const sab = new SharedArrayBuffer(8);
    const clock = new BigInt64Array(sab);
    Atomics.store(clock, 0, BigInt(Date.now()));

    let previousTick = Date.now();
    heartbeatTimer = setInterval(() => {
      const now = Date.now();
      const gap = now - previousTick;
      previousTick = now;
      Atomics.store(clock, 0, BigInt(now));
      if (gap > cfg.stallMs) {
        try {
          log.warn(`[loop-watchdog] main thread resumed after ${gap}ms`);
          metric.count("event_loop_stall", { ms: bucketStallMs(gap) });
          metric.observe("event_loop_stall_ms", gap);
        } catch {
        }
      }
    }, 1_000);
    heartbeatTimer.unref();

    worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: {
        sab,
        stallMs: cfg.stallMs,
        profileMs: cfg.profileMs,
        rearmAgeMs: REARM_AGE_MS,
        idleRatio: NATIVE_BLOCK_IDLE_RATIO,
        redis: redisWorkerConfig(),
      },
    });
    const spawned = worker;
    spawned.on("message", (msg: unknown) => {
      if (!msg || typeof msg !== "object") return;
      const m = msg as { type?: string; sessionId?: string; ownerToken?: string };
      if (m.type === "ownership-ready") {
        setOwnershipRefreshPort(spawned);
        log.info("[loop-watchdog] ownership refresh moved to the watchdog thread");
        return;
      }
      if (m.type === "lost" && m.sessionId && m.ownerToken) {
        void handleOwnershipLoss(m.sessionId, m.ownerToken);
      }
    });
    spawned.on("error", (err) => {
      log.warn("[loop-watchdog] worker error:", err);
      setOwnershipRefreshPort(null);
    });
    spawned.on("exit", () => {
      setOwnershipRefreshPort(null);
    });
    spawned.unref();

    log.info(
      `[loop-watchdog] armed stallMs=${cfg.stallMs} profileMs=${cfg.profileMs}`,
    );
  } catch (err) {
    log.warn("[loop-watchdog] failed to start:", err);
  }
}

export function stopLoopWatchdog(): void {
  try {
    setOwnershipRefreshPort(null);
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    const w = worker;
    worker = null;
    if (w) void w.terminate().catch(() => {});
  } catch {
  }
}
