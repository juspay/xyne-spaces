import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Redis } from "ioredis";
import {
  OWNERSHIP_CLAIM_SCRIPT,
  advertiseRunOwner,
  withdrawRunOwner,
  OWNERSHIP_TTL_SECONDS,
  POD_ALIVE_TTL_SECONDS,
  __setOwnershipClientForTests,
  claimOwnership,
  createOwnerToken,
  currentOwnerPod,
  fenceSession,
  handleOwnershipLoss,
  inspectOwner,
  isFencedSession,
  isOwnedByOther,
  ownerPodFromToken,
  ownerStatus,
  podAddress,
  podAddrKey,
  podAliveKey,
  podName,
  refreshOwnership,
  registerOwnedSession,
  releaseOwnership,
  setOwnershipRefreshPort,
  unfenceSession,
  unregisterOwnedSession,
} from "../src/run-ownership.js";
import { signPodAddress } from "../src/service-assertion.js";
import { useRuntimeTestKey } from "./runtime-test-key.js";

interface Entry {
  value: string;
  ttl: number;
}

function memoryRedis(): { stub: Redis; store: Map<string, Entry> } {
  const store = new Map<string, Entry>();
  const stub = {
    async set(key: string, value: string, _ex: string, ttl: number) {
      store.set(key, { value, ttl: Number(ttl) });
      return "OK";
    },
    async get(key: string) {
      return store.get(key)?.value ?? null;
    },
    async exists(key: string) {
      return store.has(key) ? 1 : 0;
    },
    async eval(script: string, _n: number, key: string, token: string, ttl?: string, takeoverFrom?: string) {
      const current = store.get(key)?.value ?? null;
      if (script === OWNERSHIP_CLAIM_SCRIPT) {
        if (current !== null && current !== token && !(takeoverFrom && current === takeoverFrom)) return 0;
        store.set(key, { value: token, ttl: Number(ttl) });
        return 1;
      }
      if (current !== token) return 0;
      if (script.includes("DEL")) {
        store.delete(key);
        return 1;
      }
      store.set(key, { value: token, ttl: Number(ttl) });
      return 1;
    },
    on() {
      return this;
    },
  } as unknown as Redis;
  return { stub, store };
}

function throwingRedis(): Redis {
  const boom = async () => {
    throw new Error("redis down");
  };
  return { set: boom, get: boom, exists: boom, eval: boom, on() { return this; } } as unknown as Redis;
}

beforeEach(() => {
  useRuntimeTestKey();
});

/** The token `pod` holds `sessionId` with. */
function tokenOf(pod: string, sessionId: string): string {
  process.env["POD_ID"] = pod;
  try {
    return createOwnerToken(sessionId);
  } finally {
    delete process.env["POD_ID"];
  }
}

describe("run-ownership", () => {
  beforeEach(() => {
    process.env["REDIS_HOST"] = "127.0.0.1";
  });

  it("creates distinct owner tokens with a pod prefix", () => {
    const a = tokenOf("pod-a", "s1");
    expect(a.startsWith("pod-a:")).toBe(true);
    expect(a).not.toBe(tokenOf("pod-a", "s1"));
  });

  it("claims with a TTL and reports ownership to the holder", async () => {
    const { stub, store } = memoryRedis();
    __setOwnershipClientForTests(stub);
    await claimOwnership("s1", "tok-1");
    expect(store.get("claw:run-owner:s1")).toEqual({ value: "tok-1", ttl: OWNERSHIP_TTL_SECONDS });
    expect(await isOwnedByOther("s1", "tok-1")).toBe(false);
  });

  it("reports a foreign holder and an unowned session", async () => {
    const { stub } = memoryRedis();
    __setOwnershipClientForTests(stub);
    await claimOwnership("s2", "tok-old");
    expect(await isOwnedByOther("s2", "tok-new")).toBe(true);
    expect(await isOwnedByOther("absent", "tok-new")).toBe(false);
  });

  it("refreshes only for the current owner", async () => {
    const { stub, store } = memoryRedis();
    __setOwnershipClientForTests(stub);
    await claimOwnership("s3", "tok-1");
    expect(await refreshOwnership("s3", "tok-1")).toBe(true);
    store.set("claw:run-owner:s3", { value: "tok-2", ttl: OWNERSHIP_TTL_SECONDS });
    expect(await refreshOwnership("s3", "tok-1")).toBe(false);
    expect(store.get("claw:run-owner:s3")?.value).toBe("tok-2");
  });

  it("releases only when still the owner", async () => {
    const { stub, store } = memoryRedis();
    __setOwnershipClientForTests(stub);
    await claimOwnership("s4", "tok-1");
    expect(await releaseOwnership("s4", "tok-other")).toBe(false);
    expect(store.has("claw:run-owner:s4")).toBe(true);
    expect(await releaseOwnership("s4", "tok-1")).toBe(true);
    expect(store.has("claw:run-owner:s4")).toBe(false);
  });

  it("never overwrites a holder it was not told to take over from", async () => {
    const { stub, store } = memoryRedis();
    __setOwnershipClientForTests(stub);
    expect(await claimOwnership("s6", "tok-1")).toBe(true);
    expect(await claimOwnership("s6", "tok-2")).toBe(false);
    expect(await claimOwnership("s6", "tok-2", "tok-stale")).toBe(false);
    expect(store.get("claw:run-owner:s6")?.value).toBe("tok-1");
    expect(await claimOwnership("s6", "tok-1")).toBe(true);
  });

  it("takes over only from the exact dead holder that was inspected", async () => {
    const { stub, store } = memoryRedis();
    __setOwnershipClientForTests(stub);
    await claimOwnership("s7", "dead-pod:aaa");
    expect(await claimOwnership("s7", "worker-a:bbb", "dead-pod:aaa")).toBe(true);
    expect(await claimOwnership("s7", "worker-b:ccc", "dead-pod:aaa")).toBe(false);
    expect(store.get("claw:run-owner:s7")?.value).toBe("worker-a:bbb");
  });

  it("fails open when redis throws", async () => {
    __setOwnershipClientForTests(throwingRedis());
    expect(await claimOwnership("s5", "tok")).toBe(true);
    expect(await refreshOwnership("s5", "tok")).toBe(true);
    expect(await isOwnedByOther("s5", "tok")).toBe(false);
    expect(await releaseOwnership("s5", "tok")).toBe(false);
  });

  it("fences and unfences sessions", () => {
    expect(isFencedSession("s6")).toBe(false);
    fenceSession("s6");
    expect(isFencedSession("s6")).toBe(true);
    expect(isFencedSession("s7")).toBe(false);
    expect(isFencedSession(undefined)).toBe(false);
    unfenceSession("s6");
    expect(isFencedSession("s6")).toBe(false);
  });
});

describe("ownerPodFromToken", () => {
  it("names the pod that signed the token for this session", () => {
    const token = createOwnerToken("s1");
    expect(token.split(":")).toHaveLength(2);
    expect(ownerPodFromToken(token, "s1")).toBe(podName());
    expect(ownerPodFromToken(tokenOf("xyne-claw-7d9f-abc", "s1"), "s1")).toBe("xyne-claw-7d9f-abc");
  });

  it("returns null for a token no pod signed, or signed for another session or as another pod", () => {
    const token = tokenOf("pod-a", "s1");
    expect(ownerPodFromToken(token, "s2")).toBeNull();
    expect(ownerPodFromToken(token.replace("pod-a:", "pod-b:"), "s1")).toBeNull();
    for (const raw of ["pod-a:0d1e2f34-5678-4abc-9def-0123456789ab", "no-colon-here", ":leading", ""]) expect(ownerPodFromToken(raw, "s1"), raw).toBeNull();
  });
});

describe("ownerStatus", () => {
  const mine = "pod-a:11111111-1111-4111-8111-111111111111";
  let theirs = "";

  beforeEach(() => {
    theirs = tokenOf("pod-b", "s1");
    process.env["REDIS_HOST"] = "127.0.0.1";
  });

  it("is free when nobody holds the key", async () => {
    const { stub } = memoryRedis();
    __setOwnershipClientForTests(stub);
    expect(await ownerStatus("s1", mine)).toBe("free");
  });

  it("is mine when the key holds my own token", async () => {
    const { stub } = memoryRedis();
    __setOwnershipClientForTests(stub);
    await claimOwnership("s1", mine);
    expect(await ownerStatus("s1", mine)).toBe("mine");
  });

  it("is alive-other while the holding pod still publishes its pod-alive key", async () => {
    const { stub, store } = memoryRedis();
    __setOwnershipClientForTests(stub);
    await claimOwnership("s1", theirs);
    store.set(podAliveKey("pod-b"), { value: String(Date.now()), ttl: POD_ALIVE_TTL_SECONDS });
    expect(await ownerStatus("s1", mine)).toBe("alive-other");
  });

  it("is dead-other once the holding pod's alive key has lapsed", async () => {
    const { stub } = memoryRedis();
    __setOwnershipClientForTests(stub);
    await claimOwnership("s1", theirs);
    expect(await ownerStatus("s1", mine)).toBe("dead-other");
  });

  it("is dead-other when no pod signed the holder, whatever pod it names", async () => {
    const { stub, store } = memoryRedis();
    __setOwnershipClientForTests(stub);
    await claimOwnership("s1", "pod-b:22222222-2222-4222-8222-222222222222");
    store.set(podAliveKey("pod-b"), { value: String(Date.now()), ttl: POD_ALIVE_TTL_SECONDS });
    expect(await ownerStatus("s1", mine)).toBe("dead-other");
  });

  it("fails open to free when redis throws", async () => {
    __setOwnershipClientForTests(throwingRedis());
    expect(await ownerStatus("s1", mine)).toBe("free");
  });

  it("returns the holder token alongside the status", async () => {
    const { stub } = memoryRedis();
    __setOwnershipClientForTests(stub);
    expect(await inspectOwner("s1", mine)).toEqual({ status: "free", holder: null });
    await claimOwnership("s1", theirs);
    expect(await inspectOwner("s1", mine)).toEqual({ status: "dead-other", holder: theirs });
  });

  it("names the holding pod for the takeover log", async () => {
    const { stub } = memoryRedis();
    __setOwnershipClientForTests(stub);
    await claimOwnership("s1", theirs);
    expect(await currentOwnerPod("s1")).toBe("pod-b");
    expect(await currentOwnerPod("absent")).toBeNull();
  });
});

describe("refresh strategy switch", () => {
  const token = "pod-a:33333333-3333-4333-8333-333333333333";

  beforeEach(() => {
    process.env["REDIS_HOST"] = "127.0.0.1";
    __setOwnershipClientForTests(memoryRedis().stub);
    vi.useFakeTimers();
  });

  afterEach(() => {
    setOwnershipRefreshPort({ postMessage: () => {} });
    unregisterOwnedSession("s1");
    setOwnershipRefreshPort(null);
    vi.useRealTimers();
  });

  it("posts own/release to the worker port instead of ticking on the main thread", () => {
    const posted: unknown[] = [];
    setOwnershipRefreshPort({ postMessage: (m) => posted.push(m) });

    registerOwnedSession("s1", token, () => {});
    expect(posted).toEqual([{ type: "own", sessionId: "s1", ownerToken: token }]);
    expect(vi.getTimerCount()).toBe(0);

    unregisterOwnedSession("s1");
    expect(posted[1]).toEqual({ type: "release", sessionId: "s1" });
  });

  it("hands sessions registered before the worker was ready over to it", () => {
    registerOwnedSession("s1", token, () => {});
    expect(vi.getTimerCount()).toBe(1);

    const posted: unknown[] = [];
    setOwnershipRefreshPort({ postMessage: (m) => posted.push(m) });

    expect(posted).toEqual([{ type: "own", sessionId: "s1", ownerToken: token }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("falls back to the main-thread heartbeat when the worker goes away", () => {
    setOwnershipRefreshPort({ postMessage: () => {} });
    registerOwnedSession("s1", token, () => {});
    expect(vi.getTimerCount()).toBe(0);

    setOwnershipRefreshPort(null);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("runs onLost once, and only for the token still registered", async () => {
    const lost = vi.fn();
    const { stub } = memoryRedis();
    __setOwnershipClientForTests(stub);
    await claimOwnership("s1", tokenOf("pod-b", "s1"));
    setOwnershipRefreshPort({ postMessage: () => {} });
    registerOwnedSession("s1", token, lost);

    await handleOwnershipLoss("s1", "pod-b:44444444-4444-4444-8444-444444444444");
    expect(lost).not.toHaveBeenCalled();

    await Promise.all([handleOwnershipLoss("s1", token), handleOwnershipLoss("s1", token)]);
    expect(lost).toHaveBeenCalledTimes(1);
  });

  it("keeps the run and takes its key back when no pod signed the new holder", async () => {
    const lost = vi.fn();
    const posted: unknown[] = [];
    const { stub, store } = memoryRedis();
    __setOwnershipClientForTests(stub);
    registerOwnedSession("s1", token, lost);
    setOwnershipRefreshPort({ postMessage: (m) => posted.push(m) });
    for (const value of ["pod-b:44444444-4444-4444-8444-444444444444", tokenOf("pod-b", "s2")]) {
      posted.length = 0;
      store.set("claw:run-owner:s1", { value, ttl: OWNERSHIP_TTL_SECONDS });
      await handleOwnershipLoss("s1", token);
      expect(store.get("claw:run-owner:s1")?.value).toBe(token);
      expect(posted).toEqual([{ type: "own", sessionId: "s1", ownerToken: token }]);
    }
    expect(lost).not.toHaveBeenCalled();
  });
});

describe("direct run owner advertisement", () => {
  beforeEach(() => {
    process.env["REDIS_HOST"] = "127.0.0.1";
    process.env["POD_ID"] = "pod-direct";
    setOwnershipRefreshPort({ postMessage: () => {} });
  });

  afterEach(() => {
    setOwnershipRefreshPort(null);
    unregisterOwnedSession("chat-1");
    delete process.env["POD_ID"];
  });

  it("lets any pod find the pod running a direct run, and clears it when the run ends", async () => {
    const { stub, store } = memoryRedis();
    __setOwnershipClientForTests(stub);

    const token = await advertiseRunOwner("chat-1", () => {});
    expect(token?.startsWith("pod-direct:")).toBe(true);
    expect(await currentOwnerPod("chat-1")).toBe("pod-direct");

    await withdrawRunOwner("chat-1", token);
    expect(store.has("claw:run-owner:chat-1")).toBe(false);
    expect(await currentOwnerPod("chat-1")).toBeNull();
  });

  it("does not take a session another runner already owns", async () => {
    const { stub, store } = memoryRedis();
    __setOwnershipClientForTests(stub);
    await claimOwnership("chat-1", "pod-queue:11111111-1111-4111-8111-111111111111");

    expect(await advertiseRunOwner("chat-1", () => {})).toBeNull();
    await withdrawRunOwner("chat-1", null);
    expect(store.get("claw:run-owner:chat-1")?.value).toBe("pod-queue:11111111-1111-4111-8111-111111111111");
  });

  it("fences a direct run and stops it once another runner holds its session, until it has ended", async () => {
    const { stub } = memoryRedis();
    __setOwnershipClientForTests(stub);
    const onLost = vi.fn();
    const token = await advertiseRunOwner("chat-1", onLost);
    expect(isFencedSession("chat-1")).toBe(false);

    await claimOwnership("chat-1", tokenOf("pod-queue", "chat-1"), token);
    await handleOwnershipLoss("chat-1", token!);
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(isFencedSession("chat-1")).toBe(true);

    await withdrawRunOwner("chat-1", token);
    expect(isFencedSession("chat-1")).toBe(false);
  });

  it("never blocks a run when Redis is down", async () => {
    __setOwnershipClientForTests(throwingRedis());
    const token = await advertiseRunOwner("chat-1", () => {});
    expect(token).not.toBeNull();
    await expect(withdrawRunOwner("chat-1", token)).resolves.toBeUndefined();
  });
});

describe("pod address", () => {
  afterEach(() => {
    delete process.env["POD_ID"];
  });

  it("is read back only as the pod itself published it", async () => {
    const { stub, store } = memoryRedis();
    __setOwnershipClientForTests(stub);
    const signed = signPodAddress("pod-a", "http://10.0.0.7:3002", 120);
    store.set(podAddrKey("pod-a"), { value: signed, ttl: 120 });
    store.set(podAddrKey("pod-b"), { value: signed, ttl: 120 });
    store.set(podAddrKey("pod-c"), { value: "http://10.0.0.9:3002", ttl: 120 });
    store.set(podAddrKey("pod-d"), { value: signPodAddress("pod-d", "http://10.0.0.8:3002", -60), ttl: 120 });
    expect(await podAddress("pod-a")).toBe("http://10.0.0.7:3002");
    for (const pod of ["pod-b", "pod-c", "pod-d", "pod-e"]) expect(await podAddress(pod), pod).toBeNull();
  });
});

describe("timing constants", () => {
  it("keeps the owner TTL on the 180s lock and the pod-alive key short-lived", () => {
    expect(OWNERSHIP_TTL_SECONDS).toBe(180);
    expect(POD_ALIVE_TTL_SECONDS).toBe(120);
  });
});
