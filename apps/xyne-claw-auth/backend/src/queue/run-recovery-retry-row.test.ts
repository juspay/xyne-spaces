/**
 * A recovery retry (run-recovery-worker.ts dispatchRetry) writes its row before dispatch; when the
 * run start refuses it, that row is marked failed instead of staying "running".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  redis: new Map<string, string>(),
  running: new Set<string>(),
  jobs: [] as Array<Record<string, unknown>>,
  processor: undefined as undefined | ((job: unknown) => Promise<void>),
  started: { ok: false, status: 403, error: "start refused" } as { ok: boolean; status?: number; error?: string; sessionId?: string },
  failed: [] as Array<[string, string]>,
  dispatched: [] as Array<Record<string, unknown>>,
}));

vi.mock("bullmq", () => ({
  Queue: class { async add(_name: string, data: Record<string, unknown>) { m.jobs.push(data); return {}; } async getJob() { return undefined; } async close() {} },
  Worker: class {
    constructor(_name: string, processor: (job: unknown) => Promise<void>) { m.processor = processor; }
    on() { return this; }
    async close() {}
  },
}));
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      get: async (k: string) => m.redis.get(k) ?? null,
      set: async (k: string, v: string) => (m.redis.set(k, v), "OK"),
      del: async (...keys: string[]) => keys.filter((k) => m.redis.delete(k)).length,
      zremrangebyscore: async () => 0,
      zrange: async () => [...m.running],
      multi: () => {
        const writes: Array<() => void> = [];
        const tx = {
          set: (k: string, v: string) => (writes.push(() => m.redis.set(k, v)), tx),
          zadd: (_k: string, _score: number, id: string) => (writes.push(() => m.running.add(id)), tx),
          zrem: (_k: string, id: string) => (writes.push(() => m.running.delete(id)), tx),
          exec: async () => writes.map((write) => (write(), [null, 1])),
        };
        return tx;
      },
    }),
  },
}));
vi.mock("../config.js", () => ({ CONFIG: { internalUrl: "http://claw.invalid" } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../lib/spaces-api.js", () => ({ spacesAppFetch: vi.fn() }));
vi.mock("../lib/message-queue.js", () => ({ enqueueMessage: vi.fn() }));
vi.mock("./run-execution-queue.js", () => ({ isRunWaitingInQueue: vi.fn(async () => false) }));
vi.mock("../services/storageService.js", () => ({ gcsService: { getFileBuffer: async () => { throw new Error("404"); } } }));
vi.mock("../lib/run-control.js", () => ({
  runFor: vi.fn(async (body: Record<string, unknown>) => (m.dispatched.push(body), m.started)),
}));
vi.mock("../repositories/index.js", () => ({
  agentRunRepository: {
    startRetry: vi.fn(async (_from: string, sessionId: string) => ({ sessionId })),
    failIfRunning: vi.fn(async (sessionId: string, error: string) => (m.failed.push([sessionId, error]), 1)),
  },
}));

const { closeRunRecoveryWorker, initRunRecoveryWorker } = await import("./run-recovery-worker.js");
initRunRecoveryWorker();

beforeEach(() => {
  m.failed = [];
  m.dispatched = [];
  m.jobs = [];
  m.running = new Set();
  m.redis = new Map([["run-recovery:root-1", JSON.stringify({
    rootSessionId: "root-1", activeSessionId: "root-1", status: "running", retriesUsed: 0, maxRetries: 3,
    timeoutMs: 60_000, retryBackoffMs: 1_000, lastHeartbeatAt: 0, retryScheduled: true, lastError: null,
    dispatchPayload: { userId: "user-a", task: "t", conversationId: "chat-1", agentSlug: "helper", orgId: "org-1" },
    sessionContext: { responseMode: "conversation" }, sessionHistory: ["root-1"],
  })]]);
});

describe("a recovery retry the run start refuses", () => {
  it("marks its pre-written row failed", async () => {
    m.started = { ok: false, status: 403, error: "start refused" };
    await m.processor!({ data: { type: "dispatch", rootSessionId: "root-1", reason: "no heartbeat" } });
    expect(m.dispatched).toHaveLength(1);
    expect(m.failed).toEqual([[m.dispatched[0]!["sessionId"], "start refused"]]);
  });

  it("leaves a started retry's row alone", async () => {
    m.started = { ok: true, sessionId: "started" };
    await m.processor!({ data: { type: "dispatch", rootSessionId: "root-1", reason: "no heartbeat" } });
    expect(m.failed).toEqual([]);
  });
});

describe("the list of running recoveries", () => {
  const restart = async () => {
    await closeRunRecoveryWorker();
    initRunRecoveryWorker();
  };
  const setState = (change: Record<string, unknown>) =>
    m.redis.set("run-recovery:root-1", JSON.stringify({ ...JSON.parse(m.redis.get("run-recovery:root-1")!), ...change }));

  it("holds a run while its recovery runs, and a restart watches it again", async () => {
    m.started = { ok: true, sessionId: "started" };
    await m.processor!({ data: { type: "dispatch", rootSessionId: "root-1", reason: "no heartbeat" } });
    expect([...m.running]).toEqual(["root-1"]);
    setState({ lastHeartbeatAt: Date.now() });
    m.jobs = [];
    await restart();
    await vi.waitFor(() => expect(m.jobs).toEqual([expect.objectContaining({ rootSessionId: "root-1" })]));
  });

  it("drops a run whose recovery ended", async () => {
    m.running.add("root-1");
    setState({ lastHeartbeatAt: Date.now() - 2 * 60 * 60 * 1000 });
    await restart();
    await vi.waitFor(() => expect([...m.running]).toEqual([]));
    expect(JSON.parse(m.redis.get("run-recovery:root-1")!)).toMatchObject({ status: "exhausted" });
    expect(m.jobs).toEqual([]);
  });
});
