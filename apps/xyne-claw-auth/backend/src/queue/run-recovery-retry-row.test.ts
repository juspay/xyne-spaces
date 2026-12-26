/**
 * A recovery retry (run-recovery-worker.ts dispatchRetry) writes its row before dispatch; when the
 * run start refuses it, that row is marked failed instead of staying "running".
 */
import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  redis: new Map<string, string>(),
  processor: undefined as undefined | ((job: unknown) => Promise<void>),
  started: { ok: false, status: 403, error: "start refused" } as { ok: boolean; status?: number; error?: string; sessionId?: string },
  failed: [] as Array<[string, string]>,
  dispatched: [] as Array<Record<string, unknown>>,
  browsers: [] as unknown[],
  notes: [] as unknown[],
}));

vi.mock("bullmq", () => ({
  Queue: class { async add() { return {}; } },
  Worker: class {
    constructor(_name: string, processor: (job: unknown) => Promise<void>) { m.processor = processor; }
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
vi.mock("../config.js", () => ({ CONFIG: { actionSigningKey: randomBytes(32), internalUrl: "http://claw.invalid" } }));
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
    startRetry: vi.fn(async (_from: string, sessionId: string) => ({ sessionId })),
    failIfRunning: vi.fn(async (sessionId: string, error: string) => (m.failed.push([sessionId, error]), 1)),
  },
}));

const { readNote, signNote } = await import("../lib/session-note.js");
const { initRunRecoveryWorker, registerRunRecovery } = await import("./run-recovery-worker.js");
initRunRecoveryWorker();

const experiment = { id: "exp", epoch: 2, deadlineAt: new Date().toISOString() };
const delivery = {
  mentionedUserId: "user-a", senderId: "user-a", senderName: "Alice",
  channelId: "room", channelName: "Room", conversationId: "chat-1", task: "t",
  responseMode: "conversation" as const, bot: { clawAgentId: "agent" },
  spacesAppId: "", spacesAppUserId: "", resultForwardUrl: "https://example.org/result",
};

const stateKey = (root: string) => `run-recovery:${root}`;
const savedState = (root = "root-1") => readNote<Record<string, any>>(stateKey(root), m.redis.get(stateKey(root)) ?? null)!;
const saveState = (state: Record<string, any>) => m.redis.set(stateKey(state["rootSessionId"]), signNote(stateKey(state["rootSessionId"]), state));

beforeEach(() => {
  m.failed = [];
  m.dispatched = [];
  m.browsers = [];
  m.notes = [];
  m.redis.clear();
  saveState({
    rootSessionId: "root-1", activeSessionId: "root-1", status: "running", retriesUsed: 0, maxRetries: 3,
    timeoutMs: 60_000, retryBackoffMs: 1_000, lastHeartbeatAt: 0, retryScheduled: true, lastError: null,
    dispatchPayload: { userId: "user-a", task: "t", conversationId: "chat-1", agentSlug: "helper", orgId: "org-1", experiment },
    sessionContext: delivery, sessionHistory: ["root-1"],
  });
});

describe("a recovery retry the run start refuses", () => {
  it("marks its pre-written row failed", async () => {
    m.started = { ok: false, status: 403, error: "start refused" };
    await m.processor!({ data: { type: "dispatch", rootSessionId: "root-1", reason: "no heartbeat" } });
    expect(m.dispatched).toHaveLength(1);
    expect(m.failed).toEqual([[m.dispatched[0]!["sessionId"], "start refused"]]);
    expect(savedState().lastError).toBe("not-started");
  });

  it("leaves a started retry's row alone", async () => {
    m.started = { ok: true, sessionId: "started" };
    await m.processor!({ data: { type: "dispatch", rootSessionId: "root-1", reason: "no heartbeat" } });
    expect(m.dispatched[0]?.["experiment"]).toEqual(experiment);
    expect(m.failed).toEqual([]);
  });
});

it("restores delivery only through the signed retry mapping and state", async () => {
  m.started = { ok: true, sessionId: "started" };
  await m.processor!({ data: { type: "dispatch", rootSessionId: "root-1", reason: "no heartbeat" } });
  const retry = String(m.dispatched[0]!["sessionId"]);
  vi.resetModules();
  const { getRecoveryContextForSession } = await import("./run-recovery-worker.js");
  expect(await getRecoveryContextForSession(retry)).toEqual(delivery);
  m.redis.set("run-recovery-session:other", m.redis.get(`run-recovery-session:${retry}`)!);
  expect(await getRecoveryContextForSession("other")).toBeNull();
  const state = "run-recovery:root-1";
  m.redis.set(state, m.redis.get(state)!.replace("example.org", "example.com"));
  expect(await getRecoveryContextForSession(retry)).toBeNull();
});

describe("a recovery retry of a run a person approved", () => {
  it("is started with the approval as it was given, and without one when there is none", async () => {
    m.started = { ok: true, sessionId: "started" };
    const plain = m.redis.get("run-recovery:root-1")!;
    const card = { action: "agent-call-run", values: {} };
    const state = savedState();
    Object.assign(state.sessionContext, { runApproval: "approval", runMessage: "msg-1", runCard: card, spacesAgent: "agent-word" });
    saveState(state);
    await m.processor!({ data: { type: "dispatch", rootSessionId: "root-1", reason: "no heartbeat" } });
    m.redis.set("run-recovery:root-1", plain);
    await m.processor!({ data: { type: "dispatch", rootSessionId: "root-1", reason: "no heartbeat" } });
    expect(m.browsers).toEqual([{ deviceSignature: "approval", signed: { message: "msg-1", card, spacesAgent: "agent-word" } }, undefined]);
  });
});

describe("a recovery retry of a run the agent owns", () => {
  it("is started with Spaces' note for it", async () => {
    m.started = { ok: true, sessionId: "started" };
    const state = savedState();
    state.dispatchPayload.userId = "agent";
    state.sessionContext.spacesAgent = "spaces-note";
    saveState(state);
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
  const saved = () => savedState("root-2");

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
