import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("../queue/run-recovery-worker.js", () => ({ hasActiveRunRecovery: vi.fn(), getRecoveryRootSessionId: vi.fn() }));
const down = () => Promise.reject(new Error("redis is down"));
vi.mock("../redis.js", () => ({
  redisService: { getConnection: () => ({ eval: down, zrem: down, zadd: down, zcard: down, zremrangebyscore: down, smembers: down }) },
}));
vi.stubEnv("TWIN_MAX_CONCURRENT_RUNS", "2");
vi.stubEnv("TWIN_QUEUE_MAX_WAIT_MS", "0");

const { LocalSlots } = await import("./local-slots.js");
const { withGlobalLlmSlot } = await import("./llm-slot.js");
const { admitAutomationRun, rebindAutomationRun, releaseAutomationRun } = await import("./agent-run-queue.js");
const { acquireTwinSlot, renameTwinSlot, releaseTwinSlot } = await import("./twin-limiter.js");

describe("LocalSlots", () => {
  afterEach(() => void vi.useRealTimers());

  it("holds to the cap per key, and an expired slot is free again", () => {
    vi.useFakeTimers();
    const slots = new LocalSlots();
    expect([slots.take("k", "a", 1, 1000), slots.take("k", "a", 1, 1000), slots.take("k", "b", 1, 1000), slots.take("other", "b", 1, 1000)]).toEqual([true, true, false, true]);
    vi.advanceTimersByTime(1000);
    expect(slots.take("k", "b", 1, 1000)).toBe(true);
  });
});

describe("while Redis is down", () => {
  it("LLM work holds to its cap in this process", async () => {
    const opts = { key: "k", cap: 1, waitMs: 100, ttlMs: 60_000, label: "test" };
    let finish!: () => void;
    const first = withGlobalLlmSlot(opts, () => new Promise<void>((r) => (finish = r)));
    await expect(withGlobalLlmSlot(opts, async () => "ran")).rejects.toThrow("slot unavailable");
    finish();
    await first;
    expect(await withGlobalLlmSlot(opts, async () => "ran")).toBe("ran");
  });

  it("an agent's write-enabled runs hold to their cap in this process", async () => {
    const admitted = [];
    for (const id of ["s1", "s2", "s3", "s4"]) admitted.push(await admitAutomationRun("org-1:helper", id));
    expect(admitted).toEqual([true, true, true, false]);
    await rebindAutomationRun("org-1:helper", "s1", "run-1");
    await releaseAutomationRun("org-1:helper", "run-1");
    expect(await admitAutomationRun("org-1:helper", "s4")).toBe(true);
  });

  it("twin runs hold to their cap in this process", async () => {
    const token = await acquireTwinSlot();
    expect(await acquireTwinSlot()).not.toBeNull();
    // At the cap with no time to wait, the dispatch is dropped as it is with Redis.
    expect(await acquireTwinSlot()).toBeNull();
    await renameTwinSlot(token!, "run-1");
    await releaseTwinSlot("run-1");
    expect(await acquireTwinSlot()).not.toBeNull();
  });
});
