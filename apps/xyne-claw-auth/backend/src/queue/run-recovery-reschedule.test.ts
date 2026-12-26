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
  failedIds: [] as string[],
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
      del: async (k: string) => (m.redis.delete(k) ? 1 : 0),
      scan: async () => ["0", [...m.redis.keys()].filter((k) => k === "run-recovery:root-1")],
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
/** The result a finished run saved, and what its callback was given. */
const saved = vi.hoisted(() => ({ marker: undefined as Record<string, unknown> | undefined, row: "running", during: undefined as (() => Promise<void>) | undefined, posts: [] as Array<{ run: unknown; url: string; body: Record<string, unknown> }>, status: 200 }));
vi.mock("../services/storageService.js", () => ({
  gcsService: {
    has: async () => saved.marker !== undefined,
    getFileBuffer: async () => {
      if (!saved.marker) throw new Error("404");
      return Buffer.from(JSON.stringify({ status: "completed", ...saved.marker }));
    },
  },
}));
vi.mock("../lib/internal-service-auth.js", () => ({
  isOwnUrl: (url: string) => url.startsWith("http://claw.invalid/"),
  postRunCallback: async (run: unknown, url: string, body: Record<string, unknown>) => {
    saved.posts.push({ run, url, body });
    await saved.during?.();
    return { ok: saved.status === 200, status: saved.status };
  },
}));
vi.mock("../lib/run-control.js", () => ({
  runFor: async () => (m.starts++, await m.duringStart?.(), m.started),
  cancelRun: async (id: string) => (m.cancelled.push(id), { status: 200, body: {} }),
}));
vi.mock("../repositories/index.js", () => ({ agentRunRepository: { startRetry: async () => true, setTask: async () => undefined, failIfRunning: async (id: string) => (m.failedIds.push(id), ++m.failedRows), findBySessionId: async (id: string) => ({ sessionId: id, userId: "user-a", agentSlug: "helper", conversationId: "chat-1", status: saved.row }) } }));

const { cancelRunRecovery, classifyRunRecoveryCallback, handleRunCompletion, initRunRecoveryWorker, isReplacedRun, rearmRunningRecoveries, touchRunRecovery } = await import("./run-recovery-worker.js");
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
  m.cancelled.length = m.failedIds.length = saved.posts.length = 0;
  Object.assign(saved, { marker: undefined, during: undefined, row: "running", status: 200 });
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
    expect([m.starts, m.failedIds]).toEqual([1, []]);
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

describe("a finished run whose result never came", () => {
  const dispatch = { type: "dispatch", rootSessionId: "root-1", reason: "no heartbeat before timeout", retriesUsed: 0 };
  const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
  const marker = { sessionId: "root-1", completedAt: minutesAgo(10), result: "⟦ref:r_a⟧", toolsUsed: ["bash"] };

  it("is delivered from what it saved, as that run and to its callback, and is not run again", async () => {
    saved.marker = marker;
    keep({ dispatchPayload: { userId: "user-a", task: "t", conversationId: "chat-1", agentSlug: "helper", orgId: "org-1", callbackUrl: "http://claw.invalid/claw/api/v1/scheduled-jobs/j1/result" } });
    wait(DISPATCH, dispatch);
    await run(DISPATCH);
    expect(saved.posts).toEqual([{
      run: { sessionId: "root-1", userId: "user-a", agentSlug: "helper" },
      url: "http://claw.invalid/claw/api/v1/scheduled-jobs/j1/result",
      body: { sessionId: "root-1", userId: "user-a", conversationId: "chat-1", agentSlug: "helper", status: "completed", result: "⟦ref:r_a⟧", toolsUsed: ["bash"], lateDelivery: true },
    }]);
    expect(m.starts).toBe(0);
    // Its callback settles it.
    expect(state()).toMatchObject({ status: "running", activeSessionId: "root-1" });
    expect([...m.jobs.keys()]).toEqual([WATCHDOG]);
  });

  it("is left to the runtime's own delivery first", async () => {
    saved.marker = { ...marker, completedAt: minutesAgo(1) };
    keep({});
    wait(DISPATCH, dispatch);
    await run(DISPATCH);
    expect(saved.posts).toEqual([]);
    expect(m.jobs.get(DISPATCH)!.delay).toBeGreaterThan(4 * 60_000);
    // A result that comes now is the run's.
    expect(await handleRunCompletion("root-1", "completed")).not.toHaveProperty("stale");
    await run(DISPATCH);
    expect(saved.posts).toEqual([]);
  });

  it("is delivered as the attempt that finished when a later one is active, which ends", async () => {
    saved.marker = marker;
    keep({ activeSessionId: "retry-1", sessionHistory: ["root-1", "retry-1"], retriesUsed: 1 });
    wait(DISPATCH, { ...dispatch, retriesUsed: 1 });
    await run(DISPATCH);
    expect(saved.posts[0]!.run).toMatchObject({ sessionId: "root-1" });
    expect(state()).toMatchObject({ activeSessionId: "root-1" });
    expect(m.cancelled).toEqual(["retry-1"]);
    expect(m.failedIds).toEqual(["retry-1"]);
  });

  it("is offered five times when its callback can't take it, then ends as failed", async () => {
    saved.marker = marker;
    saved.status = 503;
    keep({});
    wait(DISPATCH, dispatch);
    for (let i = 0; i < 6; i++) await run(DISPATCH);
    expect(saved.posts).toHaveLength(5);
    expect(state()).toMatchObject({ status: "exhausted" });
    expect(m.failedIds).toEqual(["root-1"]);
    expect(m.starts).toBe(0);
  });

  it("is delivered also when no retry is left", async () => {
    saved.marker = marker;
    keep({ lastHeartbeatAt: 0, retriesUsed: 3 });
    wait(WATCHDOG, { type: "watchdog", rootSessionId: "root-1", sessionId: "root-1" });
    await run(WATCHDOG);
    await run(DISPATCH);
    expect(saved.posts).toHaveLength(1);
  });

  it.each([["whose result was taken", "completed", "root-1"], ["that is not one of this recovery's", "running", "another-run"]])("is only settled for a run %s", async (_name, row, sessionId) => {
    saved.marker = { ...marker, sessionId };
    saved.row = row;
    keep({});
    wait(DISPATCH, dispatch);
    await run(DISPATCH);
    expect(saved.posts).toEqual([]);
    expect(state()).toMatchObject({ status: "completed" });
  });

  it("stays stopped when the person stops it while it is delivered", async () => {
    saved.marker = marker;
    saved.status = 503;
    saved.during = async () => void (await cancelRunRecovery("root-1"));
    keep({});
    wait(DISPATCH, dispatch);
    await run(DISPATCH);
    expect(state()).toMatchObject({ status: "exhausted" });
    expect(m.jobs.size).toBe(0);
  });

  it("is delivered as a retry that its recovery never recorded", async () => {
    saved.marker = { ...marker, sessionId: "retry-lost" };
    keep({});
    m.redis.set("run-recovery-session:retry-lost", "root-1");
    wait(DISPATCH, dispatch);
    await run(DISPATCH);
    expect(saved.posts[0]!.run).toMatchObject({ sessionId: "retry-lost" });
  });

  it.each([
    ["a Digital Twin's, whose draft is not in it", { sessionContext: { responseMode: "approval" } }, {}],
    ["a retried run's without text", { retriesUsed: 1 }, { result: "" }],
  ])("is not delivered when it is %s: the run ends as failed", async (_name, kept, result) => {
    saved.marker = { ...marker, ...result };
    keep(kept);
    wait(DISPATCH, dispatch);
    await run(DISPATCH);
    expect(saved.posts).toEqual([]);
    expect(state()).toMatchObject({ status: "exhausted" });
    expect(m.failedIds).toEqual(["root-1"]);
  });

  it("ends the rows of the attempts it replaced once a result is taken", async () => {
    keep({ activeSessionId: "retry-1", sessionHistory: ["root-1", "retry-1"], retriesUsed: 1 });
    m.redis.set("run-recovery-session:root-1", "root-1");
    m.redis.set("run-recovery-session:retry-1", "root-1");
    expect([await isReplacedRun("root-1"), await isReplacedRun("retry-1")]).toEqual([true, false]);
    await handleRunCompletion("retry-1", "completed");
    expect(m.failedIds).toEqual(["root-1"]);
  });

  it("is taken once: a copy that comes after it, from any attempt, is not", async () => {
    saved.marker = marker;
    saved.during = async () => void (await handleRunCompletion("root-1", "completed"));
    keep({ activeSessionId: "retry-1", sessionHistory: ["root-1", "retry-1"], retriesUsed: 1 });
    m.redis.set("run-recovery-session:root-1", "root-1");
    m.redis.set("run-recovery-session:retry-1", "root-1");
    wait(DISPATCH, { ...dispatch, retriesUsed: 1 });
    await run(DISPATCH);
    expect(state()).toMatchObject({ status: "completed" });
    // The runtime's own late copy, and a retry that replays the saved text (run.ts idempotency hit).
    for (const sessionId of ["root-1", "retry-1"]) {
      expect(await handleRunCompletion(sessionId, "completed")).toMatchObject({ stale: true });
      expect(await classifyRunRecoveryCallback(sessionId)).toBe("stale");
      expect(await isReplacedRun(sessionId)).toBe(true);
    }
  });
});

describe("a run that recovery watched before a long outage", () => {
  const silent = () => {
    keep({ activeSessionId: "retry-1", sessionHistory: ["root-1", "retry-1"], retriesUsed: 1, lastHeartbeatAt: Date.now() - 2 * 60 * 60_000 });
    m.redis.set("run-recovery-session:root-1", "root-1");
    m.redis.set("run-recovery-session:retry-1", "root-1");
  };
  const RETRY_WATCHDOG = "recovery-watchdog-root-1-retry-1";

  it("is delivered when it finished, to its own callback", async () => {
    silent();
    saved.marker = { sessionId: "retry-1", completedAt: new Date(0).toISOString(), result: "hi" };
    await rearmRunningRecoveries();
    await run(DISPATCH);
    expect(saved.posts).toEqual([expect.objectContaining({ body: expect.objectContaining({ sessionId: "retry-1", status: "completed", result: "hi" }) })]);
    expect(m.starts).toBe(0);
  });

  it("is not run again: it can still finish, and is told to have failed when it stays silent", async () => {
    silent();
    wait(DISPATCH, { type: "dispatch", rootSessionId: "root-1", reason: "timeout" });
    await rearmRunningRecoveries();
    expect(m.jobs.has(DISPATCH)).toBe(false);
    expect(await classifyRunRecoveryCallback("retry-1")).toBe("active_continuation");
    m.redis.set(STATE, JSON.stringify({ ...state(), lastHeartbeatAt: Date.now() - 61_000 }));
    await run(RETRY_WATCHDOG);
    expect(state()).toMatchObject({ status: "exhausted" });
    expect(m.failedIds).toEqual(["root-1", "retry-1"]);
    expect(m.starts).toBe(0);
  });
});
