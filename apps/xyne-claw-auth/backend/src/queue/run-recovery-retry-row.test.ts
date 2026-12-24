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

const { initRunRecoveryWorker, registerRunRecovery } = await import("./run-recovery-worker.js");
initRunRecoveryWorker();

const experiment = { id: "exp", epoch: 2, deadlineAt: new Date().toISOString() };
const delivery = {
  mentionedUserId: "user-a", senderId: "user-a", senderName: "Alice",
  channelId: "room", channelName: "Room", conversationId: "chat-1", task: "t",
  responseMode: "conversation" as const, bot: { clawAgentId: "agent" },
  spacesAppId: "", spacesAppUserId: "", resultForwardUrl: "https://example.org/result",
};

beforeEach(async () => {
  m.failed = [];
  m.dispatched = [];
  m.redis.clear();
  await registerRunRecovery({
    rootSessionId: "root-1", maxRetries: 3, timeoutMs: 60_000, retryBackoffMs: 1_000,
    dispatchPayload: {
      userId: "user-a", task: "t", conversationId: "chat-1", agentSlug: "helper", orgId: "org-1",
      eventType: "APP_MENTIONED", traceId: "trace", callbackUrl: "", progressUrl: "", channelId: "room", experiment,
    },
    sessionContext: delivery,
  });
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
