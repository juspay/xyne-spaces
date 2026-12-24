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
  warn: vi.fn(),
  findRun: vi.fn(),
  finalize: vi.fn(async () => undefined),
  posted: [] as Array<{ markdownText: string; metadata?: Record<string, any> }>,
  forwarded: [] as Array<{ url: string; body: Record<string, unknown> }>,
  as: [] as unknown[],
  redisDown: false,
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
    spacesAppUrl: "https://spaces.example.internal",
    spacesInternalUrl: "http://spaces.example.internal",
    frontendUrl: "https://auth.example.internal/",
    encryptionKey: randomBytes(16).toString("hex"),
    sessionSigningKey: randomBytes(32).toString("hex"),
    spacesDelegationPublicKeys: {},
    runRecoveryMaxRetries: 0,
  },
}));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: m.warn, info: vi.fn(), debug: vi.fn() }),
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
      eval: async () => null,
    }),
  },
}));
vi.mock("../db.js", () => ({
  prisma: {
    agentRun: {
      findUnique: m.findRun,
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
  agentRunRepository: { finalize: m.finalize, findBySessionId: async () => null },
  chatMessageRepository: { latestMessageId: async () => null, create: async () => ({}) },
  agentChainWorkflowRepository: {},
  activeGoalRepository: { findActiveByConversation: async () => null },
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


const { drainNextQueued, handleRunResult } = await import("./webhook.js");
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
  task: "report", eventType: "automation", ts: 1, resultForwardUrl: CALLBACK, ...over,
});
/** As the finishing run's callback does it: inside another person's run. */
const drain = () =>
  runAs({ kind: "run", userId: "user-a", ids: ["user-a"], orgId: "org-1", sessionId: "s-a", agentSlug: "helper" }, () => drainNextQueued(THREAD, "helper"));

beforeEach(() => {
  m.finalize.mockClear();
  m.findRun.mockReset();
  Object.assign(m, { redis: new Map(), queue: [], released: 0, posted: [], forwarded: [], dispatched: [], as: [], startAnswer: null });
});

it("settles and drains only a matching result context", async () => {
  m.redis.set("session:s-a", JSON.stringify({ agentSlug: "helper", conversationId: THREAD, senderId: "user-b", responseMode: "conversation" }));
  m.queue = [mention()];
  await runAs({ kind: "run", userId: "user-a", ids: ["user-a"], orgId: "org-1", sessionId: "s-a", agentSlug: "helper" },
    () => handleRunResult({ sessionId: "s-a", status: "completed", conversationId: THREAD, agentSlug: "helper" }));
  expect(m.warn).toHaveBeenCalledWith(expect.stringContaining("session owner mismatch session=s-a"));
  expect(m.finalize).not.toHaveBeenCalled();
  expect(m.queue).toHaveLength(1);
  expect(m.released).toBe(0);
});

const finish = () => runAs(
  { kind: "run", userId: "user-a", ids: ["user-a"], orgId: "org-1", sessionId: "s-a", agentSlug: "helper" },
  () => handleRunResult({ sessionId: "s-a", status: "completed", result: "done" }),
);
const session = { agentSlug: "helper", agentOrgId: "org-1", conversationId: THREAD, senderId: "user-a", responseMode: "conversation" };

const { resolveSessionContext, convKey, planContextForOwner } = await import("../lib/session-context.js");
const index = convKey(THREAD, "helper");
const row = { conversationId: THREAD, userId: "user-a", orgId: "org-1", agentSlug: "helper", task: "go" };

it("continues a plan with its owner’s context", async () => {
  const prior = { ...session, senderName: "Alice", senderSpacesUserId: "spaces-a", runApproval: "approval" };
  m.redis.set("session:s-a", JSON.stringify(prior));
  const ctx = await resolveSessionContext("s-a");
  expect(planContextForOwner(ctx, "user-a")).toEqual(prior);
  expect(planContextForOwner(ctx, "user-b")).toBeNull();
});

it("uses the run context until the session is registered", async () => {
  const prior = JSON.stringify({ ...session, senderId: "user-b", planMessageId: "plan" });
  m.redis.set(index, prior);
  m.findRun.mockResolvedValueOnce(row);
  const ctx = await resolveSessionContext("s-a", THREAD, "helper");
  expect(ctx).toMatchObject({ senderId: "user-a", targetUserId: "user-a", task: "go" });
  expect(ctx?.planMessageId).toBeUndefined();
  expect(m.redis.get(index)).toBe(prior);
  expect(m.redis.has("session:s-a")).toBe(false);
  m.redis.set("session:s-a", JSON.stringify(session));
  expect(await resolveSessionContext("s-a")).toEqual(session);
});

it("keeps the owner's plan and delivery", async () => {
  const prior = { ...session, planMessageId: "plan", channelDelivery: { chatId: "room" } };
  m.redis.set(index, JSON.stringify(prior));
  m.findRun.mockResolvedValueOnce(row);
  expect(await resolveSessionContext("s-a", THREAD, "helper")).toEqual(prior);
  expect(m.redis.get("session:s-a")).toBe(JSON.stringify(prior));
});

it("waits for the run before backfilling", async () => {
  m.redis.set(index, JSON.stringify(session));
  expect(await resolveSessionContext("s-a", THREAD, "helper")).toBeNull();
  expect(m.redis.has("session:s-a")).toBe(false);
});

it("drains the run queue on a Redis read error", async () => {
  m.redisDown = true;
  m.findRun.mockResolvedValueOnce(row);
  try {
    await expect(finish()).rejects.toThrow("redis down");
    expect(m.released).toBe(1);
  } finally {
    m.redisDown = false;
  }
});

it("settles and drains a matching result", async () => {
  m.redis.set("session:s-a", JSON.stringify(session));
  m.queue = [mention()];
  await finish();
  expect(m.finalize).toHaveBeenCalledWith("s-a", expect.objectContaining({ status: "completed" }));
  expect(m.dispatched).toHaveLength(1);
});

it("releases the slot on a lookup error", async () => {
  m.redis.set("session:s-a", JSON.stringify(session));
  m.findRun.mockRejectedValueOnce(new Error("lookup"));
  await expect(finish()).rejects.toThrow("lookup");
  expect(m.released).toBe(1);
});

describe("a mention that waited", () => {
  it("starts as its sender, in its workspace, with the approval and Spaces' word for which agent it names", async () => {
    m.queue = [mention()];
    await drain();
    expect(m.as).toEqual([expect.objectContaining({ kind: "user", userId: "user-b" })]);
    expect(m.dispatched[0]!.body).toMatchObject({ conversationId: THREAD, workspaceId: "ws-1" });
    expect(m.dispatched[0]!.who["browser"]).toEqual({ deviceSignature: "dev.p.s", signed: { message: "msg-1", spacesAgent: "spaces-says-helper" } });
    expect(m.released).toBe(0);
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

describe("an agent's own automation that waited", () => {
  it("starts as the agent, in a conversation of its own and its workspace", async () => {
    m.queue = [automation()];
    await drain();
    expect(m.as).toEqual([expect.objectContaining({ kind: "run", userId: "agent", agentSlug: "helper", workspaceId: "ws-1" })]);
    const { body } = m.dispatched[0]!;
    expect(body["conversationId"]).toBe(agentRunConversationId(String(body["sessionId"])));
    expect(body).toMatchObject({ workspaceId: "ws-1", eventType: "automation" });
  });

  it("tells its workflow when it can't start", async () => {
    m.queue = [automation()];
    m.startAnswer = { ok: false, status: 503, error: "no capacity" };
    await drain();
    expect(m.forwarded).toEqual([{ url: CALLBACK, body: expect.objectContaining({ status: "failed", error: expect.stringContaining("no capacity") }) }]);
    expect(m.released).toBe(1);
  });
});
