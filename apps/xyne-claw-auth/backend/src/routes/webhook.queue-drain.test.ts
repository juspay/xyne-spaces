/**
 * The real queue step (webhook.ts drainNextQueued): what a message that waited behind a busy agent starts
 * with, and who hears of it when it can't start.
 */
import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  redis: new Map<string, string>(),
  queue: [] as Array<Record<string, unknown>>,
  released: 0,
  posted: [] as Array<{ markdownText: string; metadata?: Record<string, any> }>,
  forwarded: [] as Array<{ url: string; body: Record<string, unknown> }>,
  as: [] as unknown[],
  redisDown: false,
  /** Whether the next copies of a result are taken. */
  takes: [] as boolean[],
  finalized: [] as unknown[],
  slot: "slot-1" as string | null,
  runStatus: null as string | null,
  waiting: [] as string[],
  dispatched: [] as Array<{ body: Record<string, unknown>; who: Record<string, unknown> }>,
  startAnswer: null as null | { ok: false; status: number; error: string },
}));

vi.hoisted(async () => {
  const { randomBytes: bytes } = await import("node:crypto");
  process.env["ENCRYPTION_KEY"] ||= bytes(32).toString("hex");
});
vi.mock("../config.js", () => ({
  CONFIG: {
    internalUrl: "http://claw.invalid",
    selfUrl: "https://auth.example.internal",
    xyneClawUrl: "http://claw.local",
    spacesInternalUrl: "http://spaces.example.internal",
    spacesAppUrl: "http://spaces.example.internal",
    frontendUrl: "https://auth.example.internal/",
    encryptionKey: randomBytes(16).toString("hex"),
    sessionSigningKey: randomBytes(32).toString("hex"),
    spacesDelegationPublicKeys: {},
    runRecoveryMaxRetries: 0,
  },
}));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
  createTraceId: () => "trace",
}));
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      get: async (k: string) => (m.redisDown ? Promise.reject(new Error("redis down")) : m.redis.get(k) ?? null),
      set: async (k: string, v: string, ..._rest: unknown[]) => {
        if (m.redisDown) throw new Error("redis down");
        m.redis.set(k, v);
        return "OK";
      },
      del: async (k: string) => (m.redis.delete(k), 1),
      eval: async () => m.waiting.shift() ?? null,
      smembers: async () => ["org-1:helper"],
      zrange: async () => [],
      zrem: async () => 1,
      zcard: async () => 0,
      llen: async () => m.waiting.length,
      srem: async () => 1,
    }),
  },
}));
vi.mock("../db.js", () => ({
  prisma: {
    agentRun: {
      findUnique: vi.fn(async ({ where }: { where: { sessionId: string } }) => (void where, null)),
      update: vi.fn(async () => ({})),
    },
    user: { findUnique: vi.fn(async () => ({ orgId: "org-1" })) },
    agent: { findUnique: vi.fn(async () => ({ id: "ag-1", orgId: "org-1", slug: "helper", spacesAppId: "app-1", spacesAppUserId: "bot-1", config: {} })) },
  },
}));
vi.mock("@prisma/client", () => ({ Prisma: { JsonNull: Symbol("JsonNull"), defineExtension: (x: unknown) => x }, PrismaClient: class MockPrismaClient {} }));
vi.mock("../repositories/index.js", () => ({
  agentRepository: {
    findBySlug: vi.fn(async (slug: string, orgId: string) => ({ id: "ag-desk", slug, orgId, name: "Desk", enabled: true, config: {}, spacesAppId: null })),
  },
  userRepository: {},
  userAgentConfigRepository: {},
  agentShareRepository: {},
  agentRunRepository: { takeResult: async () => m.takes.shift() ?? true, finalize: async (id: string, row: Record<string, unknown>) => void m.finalized.push([id, row["status"]]), findBySessionId: async () => (m.runStatus ? { status: m.runStatus } : null), endIfRunning: async () => 0 },
  chatMessageRepository: {},
  agentChainWorkflowRepository: {},
  activeGoalRepository: {},
  experimentRepository: {},
  agentRequestRepository: {},
}));
vi.mock("../lib/users-jit.js", () => ({ orgIdForSpacesUser: vi.fn(async () => null), ensureUserExists: vi.fn(async () => null), userIdAliasesFor: vi.fn(async (id: string) => [id]) }));
vi.mock("../lib/spaces-bot.js", () => ({ botUserIdFor: vi.fn(async () => "bot-1"), botBearer: vi.fn(), spacesBotUrl: (p: string) => `http://spaces.invalid${p}` }));
vi.mock("../lib/agent-provider-config.js", () => ({ resolveAgentProviderConfigs: vi.fn(async () => ({ providerConfigs: {}, providerOrder: [], parent: undefined })) }));
vi.mock("../lib/fast-mode.js", () => ({ resolveFastMode: vi.fn(async () => false) }));
vi.mock("../lib/automation-step-dedup.js", () => ({ claimAutomationStep: vi.fn(async () => ({ kind: "run" })) }));
// What the run start is asked for, and as whom.
vi.mock("../lib/run-control.js", () => ({
  runFor: vi.fn(async (body: Record<string, unknown>, who: Record<string, unknown>) => {
    m.dispatched.push({ body, who });
    m.as.push(currentPrincipal());
    const answer = m.startAnswer;
    m.startAnswer = null;
    return answer ?? { ok: true, sessionId: String(body["sessionId"] ?? "sess-new") };
  }),
}));
vi.mock("../lib/message-queue.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  dequeueMessage: vi.fn(async () => m.queue.shift() ?? null),
  tryAcquireSlot: vi.fn(async () => m.slot),
  releaseSlot: vi.fn(async () => void m.released++),
  refreshSlot: vi.fn(async () => undefined),
  queueDepth: vi.fn(async () => m.queue.length),
}));
vi.mock("../lib/queue-notice.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  refreshQueueNotice: vi.fn(async () => undefined),
  queueNoticeTargetFor: vi.fn(async () => null),
}));
vi.mock("../lib/data-plane.js", async (importOriginal) => ({ ...(await importOriginal<object>()), hasPasskey: vi.fn(async () => true) }));
vi.mock("../surfaces/spaces/post-message.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  postAgentMessage: vi.fn(async (_agent: unknown, msg: { markdownText: string }) => (m.posted.push(msg), { messageId: "m-1" })),
}));
vi.mock("../lib/safe-fetch.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callbackFetch: vi.fn(async (url: string, init: { body: string }) => {
    m.forwarded.push({ url, body: JSON.parse(init.body) as Record<string, unknown> });
    return new Response("{}", { status: 200 });
  }),
}));
vi.mock("../lib/service-assertion.js", async (importOriginal) => ({ ...(await importOriginal<object>()), serviceAuthHeaders: () => ({}) }));
vi.mock("./servers.js", () => ({ isVisibleToUser: vi.fn(() => true), parseConnectorMeta: vi.fn(() => ({})) }));
vi.mock("./tools.js", () => ({ buildAvailableToolsCatalog: vi.fn(() => ({})) }));
vi.mock("../services/storageService.js", () => ({ gcsService: {} }));


const { setSession } = await import("../lib/session-context.js");
const { attachSlotSession } = await import("../lib/message-queue.js");
const { drainNextQueued, handleRunResult } = await import("./webhook.js");
const { drainAgentRunQueues } = await import("../lib/agent-run-queue.js");
const { currentPrincipal, runAs } = await import("../acl/principal.js");
const { agentRunConversationId } = await import("../lib/agent-owned-run.js");

const THREAD = "cthread100000000000000000";
const CALLBACK = "http://spaces.example.internal/api/internal/automations/claw-callback/ex-1/step";
const mention = (over: Record<string, unknown> = {}) => ({
  eventId: "msg-1", conversationId: THREAD, channelId: "chan", userId: "user-b", agentSlug: "helper", orgId: "org-1", workspaceId: "ws-1",
  task: "go", eventType: "APP_MENTIONED", ts: 1, runApproval: "dev.p.s", spacesAgent: "spaces-says-helper", spacesUserId: "spaces-b", ...over,
});
const automation = (over: Record<string, unknown> = {}) => ({
  eventId: "auto-1", conversationId: THREAD, channelId: "chan", userId: "agent", agentSlug: "helper", orgId: "org-1", workspaceId: "ws-1",
  task: "⟦ref:r_000000000000000000000002⟧", eventType: "automation", ts: 1, resultForwardUrl: CALLBACK,
  runConversationId: agentRunConversationId("auto-sess"), ...over,
});
/** As the finishing run's callback does it: inside another person's run. */
const drain = () =>
  runAs({ kind: "run", userId: "user-a", ids: ["user-a"], orgId: "org-1", sessionId: "s-a", agentSlug: "helper" }, () => drainNextQueued(THREAD, "helper"));

beforeEach(() => {
  Object.assign(m, { redis: new Map(), queue: [], released: 0, posted: [], forwarded: [], waiting: [], dispatched: [], as: [], startAnswer: null, takes: [], finalized: [], slot: "slot-1", runStatus: null });
  // The started run, whose marker the session keeps as its task.
  m.redis.set("claw:data-plane-run:sess-new", JSON.stringify({ runId: "run_1", task: { ref: "r_000000000000000000000001", facts: { chars: 1, tokens: 1, empty: false } } }));
});

describe("a mention that waited", () => {
  it("starts as its sender, in its workspace, with the approval and Spaces' word for which agent it names", async () => {
    m.queue = [mention()];
    await drain();
    expect(m.as).toEqual([expect.objectContaining({ kind: "user", userId: "user-b" })]);
    expect(m.dispatched[0]!.body).toMatchObject({ conversationId: THREAD, workspaceId: "ws-1" });
    expect(m.dispatched[0]!.who["browser"]).toEqual({ deviceSignature: "dev.p.s", signed: { message: "msg-1", spacesAgent: "spaces-says-helper" } });
    expect(m.released).toBe(0);
    // Redis keeps the run's marker for the task, never a text.
    expect(JSON.parse(m.redis.get("session:sess-new")!).task).toBe("⟦ref:r_000000000000000000000001⟧");
  });

  it("asks its sender to approve it again when the approval ran out, and starts the next one", async () => {
    m.queue = [mention(), mention({ eventId: "msg-2", userId: "user-c" })];
    m.startAnswer = { ok: false, status: 403, error: "approval-required" };
    await drain();
    expect(m.posted).toHaveLength(1);
    expect(m.posted[0]!.metadata!["clawApproval"]).toMatchObject({ userId: "spaces-b", messageId: "msg-1", agent: "app-1", passkey: true });
    const kept = JSON.parse(m.redis.get(`approval-retry:${m.posted[0]!.metadata!["clawApproval"].retryToken}`)!);
    expect(kept.retry).toMatchObject({ userId: "user-b", message: "msg-1", workspaceId: "ws-1" });
    expect(m.dispatched.map((d) => d.body["userId"])).toEqual(["user-b", "user-c"]);
    expect(m.released).toBe(0);
  });

  it("offers no approval button for a card's click, which can't be approved from the thread", async () => {
    m.queue = [mention({ runCard: { action: "a", values: {} } })];
    m.startAnswer = { ok: false, status: 403, error: "approval-required" };
    await drain();
    expect(m.posted).toEqual([]);
    expect(m.released).toBe(1);
  });
});

describe("an automation that waited for the agent's other runs", () => {
  it("tells its caller when it can't start", async () => {
    m.startAnswer = { ok: false, status: 403, error: "refused" };
    m.waiting = [JSON.stringify({
      sessionId: "auto-sess", agentSlug: "helper", orgId: "org-1", enqueuedAt: 1, attempts: 0,
      body: { sessionId: "auto-sess", runAs: "agent", task: "⟦ref:r_000000000000000000000002⟧", workspaceId: "ws-1", callbackUrl: CALLBACK, clawRunAgent: "spaces-note" },
    })];
    await drainAgentRunQueues();
    await vi.waitFor(() => expect(m.forwarded).toEqual([{ url: CALLBACK, body: expect.objectContaining({ status: "failed", error: "refused" }) }]));
  });
});

describe("an agent's own automation that waited", () => {
  it("starts as the agent, in the conversation its text is sealed in and its workspace", async () => {
    m.queue = [automation()];
    await drain();
    expect(m.as).toEqual([expect.objectContaining({ kind: "run", userId: "agent", agentSlug: "helper", workspaceId: "ws-1" })]);
    expect(m.dispatched[0]!.body).toMatchObject({ conversationId: agentRunConversationId("auto-sess"), task: "⟦ref:r_000000000000000000000002⟧", workspaceId: "ws-1", eventType: "automation" });
  });

  it("starts with Spaces' note for it, kept for a retry", async () => {
    m.queue = [automation({ spacesAgent: "spaces-note" })];
    await drain();
    expect(m.dispatched[0]!.who).toMatchObject({ userId: "agent", spacesAgent: "spaces-note" });
    expect(m.dispatched[0]!.who).not.toHaveProperty("browser");
    expect(JSON.parse(m.redis.get("session:sess-new")!).spacesAgent).toBe("spaces-note");
  });

  it("is told to its workflow as failed, not started in the thread, when it names no conversation of its own", async () => {
    m.queue = [automation({ runConversationId: undefined })];
    await drain();
    expect(m.dispatched).toEqual([]);
    expect(m.forwarded).toEqual([{ url: CALLBACK, body: expect.objectContaining({ status: "failed" }) }]);
  });

  it("tells its workflow when it can't start", async () => {
    m.queue = [automation()];
    m.startAnswer = { ok: false, status: 503, error: "no capacity" };
    await drain();
    expect(m.forwarded).toEqual([{ url: CALLBACK, body: expect.objectContaining({ status: "failed", error: expect.stringContaining("no capacity") }) }]);
    expect(m.released).toBe(1);
  });
});

describe("a result that comes late", () => {
  const late = (over: Record<string, unknown> = { lateDelivery: true }) => {
    const result = () => ({ sessionId: "s-a", status: "failed", error: "gone", ...over });
    return runAs({ kind: "run", userId: "user-a", ids: ["user-a"], orgId: "org-1", sessionId: "s-a", agentSlug: "helper" }, async () => {
      m.redis.set("claw:data-plane-run:s-a", m.redis.get("claw:data-plane-run:sess-new")!);
      await setSession("s-a", { conversationId: THREAD, channelId: "chan", agentSlug: "helper", agentOrgId: "org-1", senderId: "user-a", responseMode: "conversation", task: "t" } as never);
      await handleRunResult(result(), result());
    });
  };

  it.each([
    ["leaves the turn and the queue to the run that has them by now", null, undefined, 0],
    ["starts the next message when the thread is free", "slot-1", undefined, 1],
    ["starts the next message when the turn is still its own", null, "s-a", 1],
  ])("%s", async (_name, slot, owner, started) => {
    m.slot = slot;
    if (owner) await attachSlotSession(THREAD, "helper", owner);
    m.queue = [mention()];
    await late();
    expect(m.dispatched).toHaveLength(started);
    expect(m.released).toBe(0);
  });

  it("leaves the turn to another run too when the answer comes after the run was called failed", async () => {
    m.slot = null;
    m.runStatus = "failed";
    m.queue = [mention()];
    await late({ status: "completed", error: undefined, result: "" });
    expect(m.dispatched).toEqual([]);
    expect(m.released).toBe(0);
  });
});

describe("a Digital Twin's saved result", () => {
  it("is a draft that was lost, not one it kept to itself", async () => {
    const result = () => ({ sessionId: "s-a", status: "completed", result: "text", lateDelivery: true });
    await runAs({ kind: "run", userId: "user-a", ids: ["user-a"], orgId: "org-1", sessionId: "s-a", agentSlug: "digital-twin" }, async () => {
      m.redis.set("claw:data-plane-run:s-a", m.redis.get("claw:data-plane-run:sess-new")!);
      await setSession("s-a", { conversationId: THREAD, channelId: "chan", agentSlug: "digital-twin", agentOrgId: "org-1", senderId: "user-b", mentionedUserId: "user-a", responseMode: "approval", task: "t" } as never);
      await handleRunResult(result(), result());
    });
    expect(m.finalized).toEqual([["s-a", "failed"]]);
    // Nothing goes to the thread.
    expect(m.posted).toEqual([]);
  });
});

describe("a result that comes twice", () => {
  it("is settled once", async () => {
    m.takes = [true, false];
    const result = () => ({ sessionId: "s-a", status: "completed", result: "hi" });
    const settle = () => runAs({ kind: "run", userId: "user-a", ids: ["user-a"], orgId: "org-1", sessionId: "s-a", agentSlug: "helper" }, () => handleRunResult(result(), result()));
    await Promise.all([settle(), settle()]);
    expect(m.finalized).toEqual([["s-a", "completed"]]);
  });
});
