import { describe, expect, it } from "vitest";
import {
  REARM_AGE_MS,
  bucketStallMs,
  classifyBlockedIn,
  nextWatchdogAction,
  readWatchdogConfig,
  redisWorkerConfig,
  type WatchdogState,
} from "../src/loop-watchdog.js";
import {
  OWNERSHIP_REFRESH_INTERVAL_MS,
  OWNERSHIP_TTL_SECONDS,
  POD_ALIVE_REFRESH_INTERVAL_MS,
  POD_ALIVE_TTL_SECONDS,
  podAliveKey,
  podName,
} from "../src/run-ownership.js";

describe("nextWatchdogAction", () => {
  const armed: WatchdogState = { phase: "armed", lastCaptureAt: 0 };
  const capturing: WatchdogState = { phase: "capturing", lastCaptureAt: 0 };
  const cooldown: WatchdogState = { phase: "cooldown", lastCaptureAt: 0 };

  it("does not fire below the stall threshold", () => {
    expect(nextWatchdogAction(armed, 9_999, 10_000)).toBe("none");
    expect(nextWatchdogAction(armed, 10_000, 10_000)).toBe("none");
  });

  it("fires once past the stall threshold", () => {
    expect(nextWatchdogAction(armed, 10_001, 10_000)).toBe("capture");
  });

  it("never re-fires while a capture is in flight", () => {
    expect(nextWatchdogAction(capturing, 300_000, 10_000)).toBe("none");
  });

  it("stays quiet through a long freeze after capturing", () => {
    expect(nextWatchdogAction(cooldown, 300_000, 10_000)).toBe("none");
  });

  it("re-arms only once the heartbeat actually recovers", () => {
    expect(nextWatchdogAction(cooldown, REARM_AGE_MS, 10_000)).toBe("none");
    expect(nextWatchdogAction(cooldown, REARM_AGE_MS - 1, 10_000)).toBe("rearm");
  });

  it("yields exactly one capture across a five-minute freeze", () => {
    let state: WatchdogState = { phase: "armed", lastCaptureAt: 0 };
    let captures = 0;
    for (let elapsed = 1_000; elapsed <= 300_000; elapsed += 1_000) {
      const action = nextWatchdogAction(state, elapsed, 10_000);
      if (action === "capture") {
        captures += 1;
        state = { phase: "cooldown", lastCaptureAt: elapsed };
      }
    }
    expect(captures).toBe(1);

    expect(nextWatchdogAction(state, 1_000, 10_000)).toBe("rearm");
  });
});

describe("classifyBlockedIn", () => {
  it("reports unknown when no samples were collected", () => {
    expect(classifyBlockedIn(0, 0)).toBe("unknown");
  });

  it("calls a busy JS loop javascript", () => {
    expect(classifyBlockedIn(2_000, 0)).toBe("javascript");
    expect(classifyBlockedIn(2_000, 400)).toBe("javascript");
  });

  it("calls a mostly-idle profile native-or-syscall", () => {
    expect(classifyBlockedIn(1_968, 1_958)).toBe("native-or-syscall");
    expect(classifyBlockedIn(1_000, 800)).toBe("native-or-syscall");
  });
});

describe("bucketStallMs", () => {
  it("buckets coarsely to bound label cardinality", () => {
    expect(bucketStallMs(10_500)).toBe("10s");
    expect(bucketStallMs(20_000)).toBe("15s");
    expect(bucketStallMs(45_000)).toBe("30s");
    expect(bucketStallMs(90_000)).toBe("60s");
    expect(bucketStallMs(200_000)).toBe("120s");
    expect(bucketStallMs(300_000)).toBe("300s+");
    expect(bucketStallMs(3_600_000)).toBe("300s+");
  });
});

describe("redisWorkerConfig", () => {
  it("is null without REDIS_HOST so the worker skips its Redis duties", () => {
    expect(redisWorkerConfig({})).toBeNull();
  });

  it("mirrors the ownership connection and carries the pod-alive contract", () => {
    const cfg = redisWorkerConfig({
      REDIS_HOST: "redis.internal",
      REDIS_PORT: "6380",
      REDIS_PASSWORD: "hunter2",
      REDIS_TLS: "1",
    });

    expect(cfg).toMatchObject({
      podAliveKey: podAliveKey(podName()),
      podAliveTtlSeconds: POD_ALIVE_TTL_SECONDS,
      podAliveIntervalMs: POD_ALIVE_REFRESH_INTERVAL_MS,
      ownerKeyPrefix: "claw:run-owner:",
      ownershipTtlSeconds: OWNERSHIP_TTL_SECONDS,
      ownershipIntervalMs: OWNERSHIP_REFRESH_INTERVAL_MS,
    });
    expect(cfg?.options).toMatchObject({
      host: "redis.internal",
      port: 6380,
      password: "hunter2",
    });
    expect(cfg?.auth).toMatchObject({ iam: false, tls: true });
    expect(cfg?.modulePath).toMatch(/ioredis/);
    expect(cfg?.refreshScript).toContain("redis.call('GET', KEYS[1])");
  });

  it("leaves TLS off when REDIS_TLS is false", () => {
    const cfg = redisWorkerConfig({ REDIS_HOST: "redis.internal", REDIS_TLS: "false" });
    expect(cfg?.auth.tls).toBe(false);
  });

  const tlsCa = Buffer.from("-----BEGIN CERTIFICATE-----").toString("base64");

  it("hands the worker thread the CA the server is checked against", () => {
    const cfg = redisWorkerConfig({ REDIS_HOST: "redis.internal", REDIS_TLS: "true", REDIS_TLS_CA: tlsCa });
    expect(cfg?.auth).toMatchObject({ iam: false, tls: true, tlsCa });
    expect(() => structuredClone(cfg)).not.toThrow();
  });

  it("hands the worker thread the IAM login instead of a password", () => {
    const env = { REDIS_HOST: "redis.internal", REDIS_PASSWORD: "p", REDIS_IAM_AUTH: "true", REDIS_TLS_CA: tlsCa };
    const cfg = redisWorkerConfig(env);
    expect(cfg?.auth).toMatchObject({ iam: true, tlsCa });
    expect(cfg?.options).not.toHaveProperty("password");
    expect(() => structuredClone(cfg)).not.toThrow();
  });

  it("refreshes the alive key well inside its own TTL", () => {
    expect(POD_ALIVE_REFRESH_INTERVAL_MS * 3).toBeLessThan(POD_ALIVE_TTL_SECONDS * 1_000);
    expect(OWNERSHIP_REFRESH_INTERVAL_MS * 3).toBeLessThan(OWNERSHIP_TTL_SECONDS * 1_000);
  });
});

describe("readWatchdogConfig", () => {
  it("defaults to enabled with the documented thresholds", () => {
    const cfg = readWatchdogConfig({});
    expect(cfg.enabled).toBe(true);
    expect(cfg.stallMs).toBe(10_000);
    expect(cfg.profileMs).toBe(8_000);
  });

  it("disables only on a strict '0'", () => {
    expect(readWatchdogConfig({ LOOP_WATCHDOG_ENABLED: "0" }).enabled).toBe(false);
    for (const v of ["1", "true", "", "no", "false"]) {
      expect(readWatchdogConfig({ LOOP_WATCHDOG_ENABLED: v }).enabled).toBe(true);
    }
  });

  it("honours overrides and falls back on junk", () => {
    const cfg = readWatchdogConfig({
      LOOP_WATCHDOG_STALL_MS: "30000",
      LOOP_WATCHDOG_PROFILE_MS: "2000",
    });
    expect(cfg).toMatchObject({ stallMs: 30_000, profileMs: 2_000 });

    const junk = readWatchdogConfig({ LOOP_WATCHDOG_STALL_MS: "abc", LOOP_WATCHDOG_PROFILE_MS: "-5" });
    expect(junk.stallMs).toBe(10_000);
    expect(junk.profileMs).toBe(8_000);
  });
});
