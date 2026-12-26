/**
 * A recovery job that schedules itself again (run-recovery-worker.ts scheduleJob). BullMQ ignores an
 * add whose id is taken, and a running job's still is.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type FakeJob = { id: string; data: Record<string, unknown>; delay: number; active: boolean };
const m = vi.hoisted(() => ({
  redis: new Map<string, string>(),
  jobs: new Map<string, FakeJob>(),
  processor: undefined as undefined | ((job: unknown, token?: string) => Promise<void>),
  started: { ok: true, sessionId: "started" } as Record<string, unknown>,
  cancelled: [] as string[],
  starts: 0,
  failedRows: 0,
  failAdds: 0,
  duringStart: undefined as undefined | (() => Promise<void>),
}));

vi.mock("bullmq", () => ({
  DelayedError: class DelayedError extends Error {},
  Queue: class {
    async add(_name: string, data: Record<string, unknown>, opts: { delay: number; jobId: string }) {
      if (m.failAdds > 0) { m.failAdds--; throw new Error("redis away"); }
      if (!m.jobs.has(opts.jobId)) m.jobs.set(opts.jobId, { id: opts.jobId, data, delay: opts.delay, active: false });
      return {};
    }
    async getJob(id: string) {
      const job = m.jobs.get(id);
      return job && { remove: async () => { if (job.active) throw new Error("locked"); m.jobs.delete(id); } };
    }
  },
  Worker: class {
    constructor(_name: string, processor: (job: unknown, token?: string) => Promise<void>) { m.processor = processor; }
    on() { return this; }
  },
}));
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      get: async (k: string) => m.redis.get(k) ?? null,
      set: async (k: string, v: string) => (m.redis.set(k, v), "OK"),
      scan: async () => ["0", []],
    }),
  },
}));
vi.mock("../config.js", () => ({ CONFIG: { internalUrl: "http://claw.invalid", maxSandboxDeferrals: 3, sandboxRetryDelayMs: 60_000 } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../lib/spaces-api.js", () => ({ spacesAppFetch: vi.fn() }));
vi.mock("../lib/message-queue.js", () => ({ enqueueMessage: vi.fn() }));
vi.mock("../lib/data-plane.js", () => ({ runInputMarkers: vi.fn() }));
const waiting = vi.hoisted(() => ({ yes: false }));
vi.mock("./run-execution-queue.js", () => ({ isRunWaitingInQueue: async () => waiting.yes }));
vi.mock("../services/storageService.js", () => ({ gcsService: { getFileBuffer: async () => { throw new Error("404"); } } }));
vi.mock("../lib/run-control.js", () => ({
  runFor: async () => (m.starts++, await m.duringStart?.(), m.started),
  cancelRun: async (id: string) => (m.cancelled.push(id), { status: 200, body: {} }),
}));
vi.mock("../repositories/index.js", () => ({ agentRunRepository: { startRetry: async () => true, setTask: async () => undefined, failIfRunning: async () => ++m.failedRows } }));

const { cancelRunRecovery, handleRunCompletion, initRunRecoveryWorker, touchRunRecovery } = await import("./run-recovery-worker.js");
initRunRecoveryWorker();

const WATCHDOG = "recovery-watchdog-root-1-root-1";
const DISPATCH = "recovery-dispatch-root-1";
const STATE = "run-recovery:root-1";
const state = () => JSON.parse(m.redis.get(STATE)!) as Record<string, unknown>;
const keep = (over: Record<string, unknown>) =>
  m.redis.set(STATE, JSON.stringify({
    rootSessionId: "root-1", activeSessionId: "root-1", status: "running", retriesUsed: 0, maxRetries: 3,
    timeoutMs: 60_000, retryBackoffMs: 1_000, lastHeartbeatAt: Date.now(), retryScheduled: false, lastError: null,
    dispatchPayload: { userId: "user-a", task: "t", conversationId: "chat-1", agentSlug: "helper", orgId: "org-1" },
    sessionContext: { responseMode: "conversation" }, sessionHistory: ["root-1"], ...over,
  }));

/** Runs a waiting job as BullMQ's worker does: its id is taken until it is done, or put back to wait. */
async function run(id: string): Promise<void> {
  const job = m.jobs.get(id)!;
  job.active = true;
  let moved = false;
  try {
    await m.processor!({
      ...job,
      updateData: async (data: Record<string, unknown>) => void (job.data = data),
      moveToDelayed: async (at: number, token?: string) => {
        expect(token).toBe("lock-token");
        job.delay = at - Date.now();
        moved = true;
      },
    }, "lock-token");
  } catch (err) {
    if ((err as Error).constructor.name !== "DelayedError") throw err;
    expect(moved).toBe(true);
    job.active = false;
    return;
  }
  m.jobs.delete(id);
}
const wait = (id: string, data: Record<string, unknown>) => m.jobs.set(id, { id, data, delay: 0, active: false });

beforeEach(() => {
  m.jobs.clear();
  waiting.yes = false;
  m.cancelled.length = 0;
  m.starts = m.failedRows = m.failAdds = 0;
  m.duringStart = undefined;
  m.started = { ok: true, sessionId: "started" };
});

describe("a run's watchdog", () => {
  const watchdog = { type: "watchdog", rootSessionId: "root-1", sessionId: "root-1" };

  it("keeps watching a run that is still working, check after check, and retries it once it goes silent", async () => {
    keep({ lastHeartbeatAt: Date.now() - 20_000 });
    wait(WATCHDOG, watchdog);
    for (let check = 0; check < 3; check++) {
      await run(WATCHDOG);
      const next = m.jobs.get(WATCHDOG);
      expect(next).toMatchObject({ data: watchdog });
      expect(next!.delay).toBeGreaterThan(35_000);
      expect(next!.delay).toBeLessThanOrEqual(40_000);
    }
    keep({ lastHeartbeatAt: Date.now() - 61_000 });
    await run(WATCHDOG);
    expect([...m.jobs.keys()]).toEqual([DISPATCH]);
    expect(state()).toMatchObject({ retryScheduled: true });
  });

  it("checks again a run that still waits in the run queue", async () => {
    keep({ lastHeartbeatAt: 0 });
    waiting.yes = true;
    wait(WATCHDOG, watchdog);
    await run(WATCHDOG);
    expect([...m.jobs.keys()]).toEqual([WATCHDOG]);
    expect(state()).toMatchObject({ retryScheduled: false });
  });

  it("drops the retry of a silent run that reports again before it starts, and watches on", async () => {
    keep({ lastHeartbeatAt: 0 });
    wait(WATCHDOG, watchdog);
    await run(WATCHDOG);
    await touchRunRecovery("root-1");
    await run(DISPATCH);
    expect([...m.jobs.keys()]).toEqual([WATCHDOG]);
    expect(state()).toMatchObject({ retriesUsed: 0, retryScheduled: false, activeSessionId: "root-1" });
  });

  it("retries a silent run that reported its failure before the retry started", async () => {
    keep({ lastHeartbeatAt: 0 });
    wait(WATCHDOG, watchdog);
    await run(WATCHDOG);
    await handleRunCompletion("root-1", "failed", "lost: pod gone");
    await run(DISPATCH);
    expect(state()).toMatchObject({ retriesUsed: 1, activeSessionId: "started" });
  });

  it("puts back a retry that was marked scheduled and lost", async () => {
    keep({ lastHeartbeatAt: 0, retryScheduled: true });
    wait(WATCHDOG, watchdog);
    await run(WATCHDOG);
    expect([...m.jobs.keys()]).toEqual([DISPATCH]);
  });

  it("ends with its run", async () => {
    keep({ status: "completed" });
    wait(WATCHDOG, watchdog);
    await run(WATCHDOG);
    expect(m.jobs.size).toBe(0);
  });
});

describe("a retry that could not start", () => {
  const dispatch = { type: "dispatch", rootSessionId: "root-1", reason: "no heartbeat" };

  it("is tried again until it starts, and the new run then has a watchdog", async () => {
    keep({});
    wait(DISPATCH, dispatch);
    m.started = { ok: false, status: 503, error: "start refused" };
    await run(DISPATCH);
    expect(m.jobs.get(DISPATCH)).toMatchObject({ data: { type: "dispatch", rootSessionId: "root-1" } });
    expect(state()).toMatchObject({ retriesUsed: 1, retryScheduled: true });
    m.duringStart = async () => { throw new Error("network"); };
    await run(DISPATCH);
    expect(state()).toMatchObject({ retriesUsed: 2, retryScheduled: true });
    m.duringStart = undefined;
    m.started = { ok: true, sessionId: "started" };
    await run(DISPATCH);
    expect([...m.jobs.keys()]).toEqual(["recovery-watchdog-root-1-started"]);
    expect(state()).toMatchObject({ retriesUsed: 3, retryScheduled: false, activeSessionId: "started" });
  });

  it.each([
    ["starts", { ok: true, sessionId: "started" }, ["started"]],
    ["is refused", { ok: false, status: 503, error: "start refused" }, []],
  ])("does not go on when the run was stopped while it %s", async (_n, started, cancelled) => {
    keep({});
    wait(DISPATCH, dispatch);
    m.started = started;
    m.duringStart = async () => void (await cancelRunRecovery("root-1"));
    await run(DISPATCH);
    expect(m.jobs.size).toBe(0);
    expect(m.cancelled).toEqual(cancelled);
    expect(state()).toMatchObject({ status: "exhausted" });
  });

  it("stops when the silent run reports again after a start was refused", async () => {
    keep({ lastHeartbeatAt: 0, retryScheduled: true, retryForSilence: true });
    wait(DISPATCH, { ...dispatch, retriesUsed: 0 });
    m.started = { ok: false, status: 503, error: "start refused" };
    await run(DISPATCH);
    await touchRunRecovery("root-1");
    await run(DISPATCH);
    expect(m.starts).toBe(1);
    expect([...m.jobs.keys()]).toEqual([WATCHDOG]);
  });

  it("does not give up a silent run that reports again while its last retry is refused", async () => {
    keep({ lastHeartbeatAt: 0, retryScheduled: true, retryForSilence: true, retriesUsed: 2 });
    wait(DISPATCH, { ...dispatch, retriesUsed: 2 });
    m.started = { ok: false, status: 503, error: "start refused" };
    m.duringStart = () => touchRunRecovery("root-1");
    await run(DISPATCH);
    expect(state()).toMatchObject({ status: "running", activeSessionId: "root-1" });
    expect([...m.jobs.keys()]).toEqual([WATCHDOG]);
  });

  it("goes on while a silent run stays silent and its conversation is held", async () => {
    keep({ lastHeartbeatAt: 0, retryScheduled: true, retryForSilence: true, sessionContext: { responseMode: "approval" } });
    wait(DISPATCH, { ...dispatch, retriesUsed: 0 });
    m.started = { ok: false, status: 409, error: "session_locked" };
    await run(DISPATCH);
    await run(DISPATCH);
    expect(m.starts).toBe(2);
    expect([...m.jobs.keys()]).toEqual([DISPATCH]);
  });

  it("only adds the watchdog again when that failed after the start", async () => {
    keep({ retryScheduled: true });
    wait(DISPATCH, { ...dispatch, retriesUsed: 0 });
    m.failAdds = 1;
    await run(DISPATCH);
    expect([m.starts, m.failedRows]).toEqual([1, 0]);
    expect([...m.jobs.keys()]).toEqual(["recovery-watchdog-root-1-started"]);
  });

  it("starts once when its job comes a second time", async () => {
    keep({ retryScheduled: true });
    wait(DISPATCH, { ...dispatch, retriesUsed: 0 });
    await run(DISPATCH);
    wait(DISPATCH, { ...dispatch, retriesUsed: 0 });
    await run(DISPATCH);
    expect(m.starts).toBe(1);
    expect([...m.jobs.keys()]).toEqual(["recovery-watchdog-root-1-started"]);
  });

  it("is made after all when its job comes again and the first time never got to the start", async () => {
    keep({ lastHeartbeatAt: 0, retriesUsed: 1 });
    wait(DISPATCH, { ...dispatch, retriesUsed: 0 });
    await run(DISPATCH);
    await run(WATCHDOG);
    await run(DISPATCH);
    expect(m.starts).toBe(1);
  });

  it("waits for the run that holds the thread", async () => {
    keep({ dispatchPayload: { userId: "user-a", task: "t", conversationId: "chat-1", agentSlug: "helper", orgId: "org-1", resumedFromHandoff: true } });
    wait(DISPATCH, dispatch);
    m.started = { ok: false, status: 409, error: "session_locked" };
    await run(DISPATCH);
    expect([...m.jobs.keys()]).toEqual([DISPATCH]);
    expect(state()).toMatchObject({ retriesUsed: 0, lockDeferrals: 1, retryScheduled: true });
  });
});
