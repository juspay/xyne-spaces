/**
 * A recovery retry (run-recovery-worker.ts dispatchRetry) writes its row before dispatch; when the
 * run start refuses it, that row is marked failed instead of staying "running".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  redis: new Map<string, string>(),
  processor: undefined as undefined | ((job: unknown) => Promise<void>),
  started: { ok: false, status: 403, error: "start refused" } as { ok: boolean; status?: number; error?: string; sessionId?: string },
  failed: [] as Array<[string, string]>,
  dispatched: [] as Array<Record<string, unknown>>,
  browsers: [] as unknown[],
  notes: [] as unknown[],
  queues: [] as string[],
  row: { status: "running" } as { status: string; error?: string | null },
}));

vi.mock("bullmq", () => ({
  Queue: class { constructor(name: string) { m.queues.push(name); } async add() { return {}; } async getJob() { return undefined; } },
  Worker: class {
    constructor(name: string, processor: (job: unknown) => Promise<void>) { m.queues.push(name); m.processor = processor; }
    on() { return this; }
  },
}));
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      get: async (k: string) => m.redis.get(k) ?? null,
      set: async (k: string, v: string) => (m.redis.set(k, v), "OK"),
    }),
  },
}));
vi.mock("../config.js", async () => ({ CONFIG: { sessionSigningKey: (await import("node:crypto")).randomBytes(32), internalUrl: "http://claw.invalid" } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../lib/spaces-api.js", () => ({ spacesAppFetch: vi.fn() }));
vi.mock("../lib/message-queue.js", () => ({ enqueueMessage: vi.fn() }));
const plane = vi.hoisted(() => ({ runInputMarkers: vi.fn() }));
vi.mock("../lib/data-plane.js", () => plane);
vi.mock("./run-execution-queue.js", () => ({ isRunWaitingInQueue: vi.fn(async () => false) }));
vi.mock("../services/storageService.js", () => ({ gcsService: { getFileBuffer: async () => { throw new Error("404"); } } }));
vi.mock("../lib/run-control.js", () => ({
  runFor: vi.fn(async (body: Record<string, unknown>, who: { browser?: unknown; spacesAgent?: unknown }) => (m.dispatched.push(body), m.browsers.push(who.browser), m.notes.push(who.spacesAgent), m.started)),
}));
vi.mock("../repositories/index.js", () => ({
  agentRunRepository: {
    findBySessionId: vi.fn(async () => m.row),
    startRetry: vi.fn(async (_from: string, sessionId: string) => ({ sessionId })),
    failIfRunning: vi.fn(async (sessionId: string, error: string) => (m.failed.push([sessionId, error]), 1)),
  },
}));

vi.mock("../acl/identity.js", async (original) => ({
  ...(await original<object>()),
  userPrincipal: async (userId: string, orgId: string) => ({ kind: "user", userId, ids: [userId], orgId: userId === "left-user" ? undefined : orgId }),
}));

const { agentRunRepository } = await import("../repositories/index.js");
const { initRunRecoveryWorker, registerRunRecovery } = await import("./run-recovery-worker.js");
const { readNote, signNote } = await import("../lib/session-note.js");
initRunRecoveryWorker();
/** The recovery state kept for a run, and one to keep. */
const stateOf = (root: string) => readNote<any>(`sealed:run-recovery:${root}`, m.redis.get(`sealed:run-recovery:${root}`))!;
const keep = (root: string, state: unknown) => m.redis.set(`sealed:run-recovery:${root}`, signNote(`sealed:run-recovery:${root}`, state));

const experiment = { id: "exp", epoch: 2, deadlineAt: new Date().toISOString() };

beforeEach(() => {
  m.failed = [];
  m.dispatched = [];
  m.browsers = [];
  m.notes = [];
  m.redis = new Map();
  keep("root-1", {
    rootSessionId: "root-1", activeSessionId: "root-1", status: "running", retriesUsed: 0, maxRetries: 3,
    timeoutMs: 60_000, retryBackoffMs: 1_000, lastHeartbeatAt: 0, retryScheduled: true, lastError: null,
    dispatchPayload: { userId: "user-a", task: "t", conversationId: "chat-1", agentSlug: "helper", orgId: "org-1", experiment },
    sessionContext: { responseMode: "conversation" }, sessionHistory: ["root-1"],
  });
});

it("this release's jobs are in a queue of their own", () => {
  expect(new Set(m.queues)).toEqual(new Set(["agent-run-recovery-sealed"]));
});

describe("a recovery retry the run start refuses", () => {
  it("marks its pre-written row failed", async () => {
    m.started = { ok: false, status: 403, error: "start refused" };
    await m.processor!({ data: { type: "dispatch", rootSessionId: "root-1", reason: "no heartbeat" } });
    expect(m.dispatched).toHaveLength(1);
    expect(m.failed).toEqual([[m.dispatched[0]!["sessionId"], "start refused"]]);
    expect(stateOf("root-1").lastError).toBe("not-started");
  });

  it("leaves a started retry's row alone", async () => {
    m.started = { ok: true, sessionId: "started" };
    await m.processor!({ data: { type: "dispatch", rootSessionId: "root-1", reason: "no heartbeat" } });
    expect(m.dispatched[0]?.["experiment"]).toEqual(experiment);
    expect(m.failed).toEqual([]);
  });

  it("leaves the row to the run start when there is no root row to copy", async () => {
    vi.mocked(agentRunRepository.startRetry).mockResolvedValueOnce(null);
    m.started = { ok: true, sessionId: "started" };
    await m.processor!({ data: { type: "dispatch", rootSessionId: "root-1", reason: "no heartbeat" } });
    expect(m.dispatched).toMatchObject([{ __persistedByCaller: false, __skipUserMessagePersist: true }]);
  });
});

describe("a recovery retry of a run that was stopped", () => {
  it("is not started, and its recovery ends", async () => {
    const retry = () => m.processor!({ data: { type: "dispatch", rootSessionId: "root-1", reason: "no heartbeat" } });
    // Its row still says running: the result never came.
    m.redis.set("brain-card:stopped:root-1", "cancelled");
    await retry();
    expect(m.dispatched).toEqual([]);
    expect(stateOf("root-1").status).toBe("exhausted");
    keep("root-1", { ...stateOf("root-1"), status: "running" });
    m.redis.set("brain-card:stopped:root-1", "1");
    for (const error of [null, "orphaned"]) {
      m.row = { status: "failed", error }; // as the release before leaves it
      await retry();
      expect(m.dispatched).toEqual([]);
      keep("root-1", { ...stateOf("root-1"), status: "running" });
    }
    m.row = { status: "running" }; // only interrupted, then lost
    await retry();
    expect(m.dispatched).toHaveLength(1);
  });
});

describe("a recovery job of a person no longer in the run's org", () => {
  it.each(["dispatch", "watchdog"])("ends the recovery on its %s, starting nothing", async (type) => {
    const state = stateOf("root-1");
    keep("root-1", { ...state, dispatchPayload: { ...state.dispatchPayload, userId: "left-user" } });
    await m.processor!({ data: { type, rootSessionId: "root-1", sessionId: "root-1", reason: "no heartbeat" } });
    expect(m.dispatched).toEqual([]);
    expect(stateOf("root-1")).toMatchObject({ status: "exhausted", retryScheduled: false });
  });
});

describe("a recovery retry of a run a person approved", () => {
  it("is started with the approval as it was given, and without one when there is none", async () => {
    m.started = { ok: true, sessionId: "started" };
    const plain = m.redis.get("sealed:run-recovery:root-1")!;
    const card = { action: "agent-call-run", values: {} };
    const state = stateOf("root-1");
    Object.assign(state.sessionContext, { runApproval: "approval", runMessage: "msg-1", runCard: card, spacesAgent: "agent-word" });
    keep("root-1", state);
    await m.processor!({ data: { type: "dispatch", rootSessionId: "root-1", reason: "no heartbeat" } });
    m.redis.set("sealed:run-recovery:root-1", plain);
    await m.processor!({ data: { type: "dispatch", rootSessionId: "root-1", reason: "no heartbeat" } });
    expect(m.browsers).toEqual([{ deviceSignature: "approval", signed: { message: "msg-1", card, spacesAgent: "agent-word" } }, undefined]);
  });
});

describe("a recovery retry of a run the agent owns", () => {
  it("is started with Spaces' note for it", async () => {
    m.started = { ok: true, sessionId: "started" };
    const state = stateOf("root-1");
    state.dispatchPayload.userId = "agent";
    state.sessionContext.spacesAgent = "spaces-note";
    keep("root-1", state);
    await m.processor!({ data: { type: "dispatch", rootSessionId: "root-1", reason: "no heartbeat" } });
    expect(m.notes).toEqual(["spaces-note"]);
    expect(m.browsers).toEqual([undefined]);
  });
});

describe("registerRunRecovery", () => {
  const register = (task: string) => registerRunRecovery({
    rootSessionId: "root-2", maxRetries: 1, timeoutMs: 60_000, retryBackoffMs: 1_000,
    dispatchPayload: { userId: "agent", task, context: "plain context", conversationId: "run-conv", agentSlug: "helper", orgId: "org-1" },
    sessionContext: { task, responseMode: "conversation" },
  } as never);
  const saved = () => stateOf("root-2");

  it("keeps the run's markers, never its text, and the run's own conversation", async () => {
    plane.runInputMarkers.mockResolvedValue({ task: "⟦ref:r_000000000000000000000001⟧", context: "⟦ref:r_000000000000000000000002⟧" });
    await register("plain task");
    expect(saved().dispatchPayload).toMatchObject({ task: "⟦ref:r_000000000000000000000001⟧", context: "⟦ref:r_000000000000000000000002⟧", conversationId: "run-conv" });
    expect(saved().sessionContext.task).toBe("⟦ref:r_000000000000000000000001⟧");
  });

  it("refuses plain text when the run has no stored markers", async () => {
    plane.runInputMarkers.mockResolvedValue(undefined);
    await expect(register("plain task")).rejects.toThrow(/no stored run/);
  });
});
