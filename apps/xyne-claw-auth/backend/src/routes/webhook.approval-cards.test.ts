/** A run's approval card that is posted in another conversation than the run's own names both. */
import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  redis: new Map<string, string>(),
  redisDown: false,
  dispatched: [] as Array<{ body: Record<string, unknown>; who: Record<string, unknown> }>,
  startAnswer: null as null | { ok: false; status: number; error: string },
  runs: new Map<string, { userId: string; agentSlug: string }>(),
  ownCallbacks: [] as Array<{ run: unknown; url: string; body: unknown }>,
  ctx: null as null | Record<string, unknown>,
  posted: [] as Array<Record<string, any>>,
}));

vi.hoisted(async () => {
  const { randomBytes: bytes } = await import("node:crypto");
  process.env["ENCRYPTION_KEY"] ||= bytes(32).toString("hex");
});
vi.mock("../config.js", () => ({
  CONFIG: {
    internalUrl: "http://claw.invalid",
    spacesAppUrl: "https://spaces.invalid",
    selfUrl: "https://auth.example.internal",
    xyneClawUrl: "http://claw.local",
    encryptionKey: randomBytes(16).toString("hex"),
    sessionSigningKey: randomBytes(32).toString("hex"),
    actionSigningKey: randomBytes(32),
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
      eval: async () => null,
    }),
  },
}));
vi.mock("../db.js", () => ({
  prisma: {
    agentRun: {
      findUnique: vi.fn(async ({ where }: { where: { sessionId: string } }) => m.runs.get(where.sessionId) ?? null),
      update: vi.fn(async () => ({})),
    },
    user: { findUnique: vi.fn(async () => null) },
  },
}));
vi.mock("@prisma/client", () => ({ Prisma: { JsonNull: Symbol("JsonNull"), defineExtension: (x: unknown) => x, raw: (x: unknown) => x, sql: (...x: unknown[]) => x, empty: "" }, PrismaClient: class MockPrismaClient {} }));
vi.mock("../repositories/index.js", () => {
  // Any method finds nothing.
  const none = (known: Record<string, unknown> = {}) => new Proxy(known, { get: (t, k) => t[k as string] ?? (async () => null) });
  return {
    agentRepository: none(), userRepository: none(), userAgentConfigRepository: none(), agentShareRepository: none(),
    chatMessageRepository: none(), agentChainWorkflowRepository: none(), activeGoalRepository: none(),
    experimentRepository: none(), agentRequestRepository: none(),
    agentRunRepository: none({ conversationOf: async (sessionId: string) => (sessionId === "sess-1" ? "run-conv" : undefined) }),
  };
});
vi.mock("../lib/users-jit.js", () => ({ orgIdForSpacesUser: vi.fn(async () => null), ensureUserExists: vi.fn(async () => null), spacesUserIdForClawUser: vi.fn(async (id: string) => id) }));
// No bot identity: the result is not interposed (the simplest dispatch path).
vi.mock("../lib/spaces-bot.js", () => ({ botUserIdFor: vi.fn(async () => ""), botBearer: vi.fn(), spacesBotUrl: (p: string) => `http://spaces.invalid${p}` }));
vi.mock("../lib/agent-provider-config.js", () => ({ resolveAgentProviderConfigs: vi.fn(async () => ({ providerConfigs: {}, providerOrder: [], parent: undefined })) }));
vi.mock("../lib/fast-mode.js", () => ({ resolveFastMode: vi.fn(async () => false) }));
vi.mock("../lib/automation-step-dedup.js", () => ({ claimAutomationStep: vi.fn(async () => ({ kind: "run" })) }));
// What the run start is asked for: the body, and the canvas its row binds.
vi.mock("../lib/run-control.js", () => ({
  runFor: vi.fn(async (body: Record<string, unknown>, who: Record<string, unknown>) => {
    if (m.startAnswer) return m.startAnswer;
    m.dispatched.push({ body, who });
    return { ok: true, sessionId: String(body["sessionId"]) };
  }),
}));
vi.mock("../lib/run-callbacks.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  postOwnCallback: vi.fn(async (run: unknown, url: string, body: unknown) => {
    m.ownCallbacks.push({ run, url, body });
    return { status: 200, body: { success: true } };
  }),
}));
// The data plane seals the task and context once, for the run's own conversation; markers stay as they are.
vi.mock("../lib/data-plane.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sealHeld: vi.fn(async (_owner: unknown, texts: string[]) => texts.map((t, i) => (t === "" || t.startsWith("⟦ref:") ? t : `⟦ref:r_held${i}⟧`))),
}));
vi.mock("./webhook-acl.js", async (importOriginal) => ({ ...(await importOriginal<object>()), resolveResultContext: vi.fn(async () => m.ctx) }));
vi.mock("../lib/spaces-db.js", async (importOriginal) => ({ ...(await importOriginal<object>()), getWorkspaceIdForUser: vi.fn(async () => "ws-1") }));
vi.mock("../lib/spaces-agent-client.js", async (importOriginal) => ({ ...(await importOriginal<object>()), agentAppId: vi.fn(async () => "app-1") }));
vi.mock("../surfaces/slack/delivery.js", () => ({ deliverSlackResult: vi.fn(async () => undefined) }));
vi.mock("../surfaces/spaces/client.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  spacesAppFetch: vi.fn(async () => ({ channelId: "dm-1" })),
  spacesBot: vi.fn(async (_path: string, { body }: { body: Record<string, unknown> }) => (m.posted.push(body), { messageId: "m-1" })),
}));
vi.mock("../surfaces/spaces/post-message.js", () => ({ postAgentMessage: vi.fn(async (_bot: unknown, body: Record<string, unknown>) => (m.posted.push(body), { messageId: "m-1" })) }));
vi.mock("./servers.js", () => ({ isVisibleToUser: vi.fn(() => true), parseConnectorMeta: vi.fn(() => ({})) }));
vi.mock("./tools.js", () => ({ buildAvailableToolsCatalog: vi.fn(() => ({})) }));
vi.mock("../services/storageService.js", () => ({ gcsService: {} }));

const { handleRunResult } = await import("./webhook.js");

const params = { slug: "triage", description: `sealed:r_${"a".repeat(24)}` };

/** The card data of the one card that `ctx`'s run posted. */
async function cardOf(ctx: Record<string, unknown>) {
  m.ctx = { agentSlug: "helper", agentId: "ag-1", agentOrgId: "org-1", senderId: "u-1", spacesAppId: "app-1", spacesAppUserId: "bot-1", ...ctx };
  const { writeActionPayload, signAction } = await import("./mcp.js");
  const core = writeActionPayload({ serverType: "agent-tools", tool: "update-agent", params, userId: "u-1" });
  const result = { sessionId: "sess-1", status: "completed", result: "Done", pendingActions: [{ ...core, signature: signAction(core) }] };
  await handleRunResult(result as never, { ...result } as never);
  const cards = m.posted.filter((p) => p["flow"]);
  expect(cards).toHaveLength(1);
  return { at: cards[0]!, data: cards[0]!["flow"].data as Record<string, unknown> };
}

beforeEach(() => {
  m.posted = [];
});

describe("handleRunResult's approval cards in another conversation", () => {
  it("of a Slack run is in the person's DM and names the Slack thread's conversation", async () => {
    const { at, data } = await cardOf({ channelId: "", conversationId: "slack-T-C-1", slackDelivery: { channelId: "C", threadTs: "1" } });
    expect(at["channelId"]).toBe("dm-1");
    expect(data).toMatchObject({ conversationId: "", runConversationId: "run-conv" });
  });

  it("of an automation is in the automation's thread and names the run's conversation", async () => {
    const { at, data } = await cardOf({ channelId: "chan-1", conversationId: "thread-1", bot: { clawAgentId: "ag-1", workspaceId: "ws-1" }, resultForwardUrl: "https://spaces.invalid/api/internal/automations/claw-callback/x" });
    expect(at).toMatchObject({ channelId: "chan-1", conversationId: "thread-1" });
    expect(data).toMatchObject({ conversationId: "thread-1", runConversationId: "run-conv" });
  });
});
