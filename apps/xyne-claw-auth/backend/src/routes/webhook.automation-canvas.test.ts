/**
 * handleAutomationWebhook's desk canvas binding, and forwardResult's run-row lookup, in the real
 * webhook.ts. An agent's own run is moved to a conversation of its own, so the run start is asked
 * to write the run's row, which binds the canvas, before it dispatches it (lib/start-run.ts); a
 * row that can't be written dispatches nothing, and the webhook answers as the run start did.
 */
import type { Request, Response } from "express";
import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  redis: new Map<string, string>(),
  redisDown: false,
  dispatched: [] as Array<{ body: Record<string, unknown>; who: Record<string, unknown> }>,
  startAnswer: null as null | { ok: false; status: number; error: string },
  runs: new Map<string, { userId: string; agentSlug: string }>(),
  ownCallbacks: [] as Array<{ run: unknown; url: string; body: unknown }>,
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
vi.mock("@prisma/client", () => ({ Prisma: { JsonNull: Symbol("JsonNull"), defineExtension: (x: unknown) => x }, PrismaClient: class MockPrismaClient {} }));
vi.mock("../repositories/index.js", () => ({
  agentRepository: {
    findBySlug: vi.fn(async (slug: string, orgId: string) => ({ id: "ag-desk", slug, orgId, name: "Desk", enabled: true, config: {}, spacesAppId: null })),
  },
  userRepository: {},
  userAgentConfigRepository: {},
  agentShareRepository: {},
  agentRunRepository: {},
  chatMessageRepository: {},
  activeGoalRepository: {},
  experimentRepository: {},
  agentRequestRepository: {},
}));
vi.mock("../lib/users-jit.js", () => ({ orgIdForSpacesUser: vi.fn(async () => null), ensureUserExists: vi.fn(async () => null) }));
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
vi.mock("./servers.js", () => ({ isVisibleToUser: vi.fn(() => true), parseConnectorMeta: vi.fn(() => ({})) }));
vi.mock("./tools.js", () => ({ buildAvailableToolsCatalog: vi.fn(() => ({})) }));
vi.mock("../services/storageService.js", () => ({ gcsService: {} }));

const { handleAutomationWebhook, forwardResult } = await import("./webhook.js");
const { agentRunConversationId } = await import("../lib/agent-owned-run.js");
const { sealHeld } = await import("../lib/data-plane.js");

function response() {
  const res = { statusCode: 200, body: undefined as unknown, status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; }, type() { return this; }, send(b: unknown) { this.body = b; return this; } };
  return res as unknown as Response & { statusCode: number; body: unknown };
}

const automation = (over: Record<string, unknown> = {}) => ({
  body: {
    sessionId: "sess-auto-1",
    task: "fill the canvas",
    callbackUrl: "https://auth.example.internal/claw/api/v1/internal/desk-canvas/callback/cv-1",
    conversationId: "desk-canvas-cv-1",
    runAs: "agent",
    ...over,
  },
  headers: {},
}) as unknown as Request;

beforeEach(() => {
  m.redis = new Map();
  m.redisDown = false;
  m.dispatched = [];
  m.startAnswer = null;
  m.runs = new Map();
  m.ownCallbacks = [];
});

describe("handleAutomationWebhook: a desk canvas generated by an agent's own run", () => {
  it("has the run's row bind the canvas, and dispatches the run in a conversation of its own", async () => {
    const res = response();
    await handleAutomationWebhook(automation(), res, "desk", "org-1");
    expect(res.statusCode).toBe(200);
    expect(m.dispatched).toHaveLength(1);
    expect(m.dispatched[0]!.body["conversationId"]).toBe(agentRunConversationId("sess-auto-1"));
    expect(m.dispatched[0]!.who["canvasConversationId"]).toBe("desk-canvas-cv-1");
  });

  it("seals the task and context for the run's conversation and dispatches the markers, once", async () => {
    await handleAutomationWebhook(automation({ context: "the thread" }), response(), "desk", "org-1");
    expect(sealHeld).toHaveBeenCalledWith(expect.objectContaining({ userId: "agent", conversationId: agentRunConversationId("sess-auto-1") }), ["fill the canvas", "the thread"], "held");
    expect(m.dispatched[0]!.body).toMatchObject({ task: "⟦ref:r_held0⟧", context: "⟦ref:r_held1⟧" });
    vi.mocked(sealHeld).mockClear();
    await handleAutomationWebhook(automation({ task: "⟦ref:r_held0⟧", context: "⟦ref:r_held1⟧" }), response(), "desk", "org-1", { queuedRunAdmitted: true });
    expect(m.dispatched[1]!.body).toMatchObject({ task: "⟦ref:r_held0⟧", context: "⟦ref:r_held1⟧" });
  });

  it("refuses a run that isn't the agent's own", async () => {
    const res = response();
    await handleAutomationWebhook(automation({ runAs: undefined, userId: "u-1" }), res, "desk", "org-1");
    expect(res.statusCode).toBe(400);
    expect(m.dispatched).toEqual([]);
  });

  it("starts the run in the automation's workspace, as the queued and recovery paths do", async () => {
    await handleAutomationWebhook(automation({ workspaceId: "ws-1" }), response(), "desk", "org-1");
    expect(m.dispatched[0]!.body["workspaceId"]).toBe("ws-1");
  });

  it("starts the run with Spaces' note for it", async () => {
    await handleAutomationWebhook(automation({ clawRunAgent: "spaces-note" }), response(), "desk", "org-1");
    expect(m.dispatched[0]!.who["spacesAgent"]).toBe("spaces-note");
    await handleAutomationWebhook(automation(), response(), "desk", "org-1");
    expect(m.dispatched[1]!.who).not.toHaveProperty("spacesAgent");
  });

  it("binds nothing for a run that generates no canvas", async () => {
    await handleAutomationWebhook(automation({ conversationId: "chat-1" }), response(), "desk", "org-1");
    expect(m.dispatched[0]!.who["canvasConversationId"]).toBeUndefined();
  });

  it("answers as the run start did when the row can't be written: nothing dispatched", async () => {
    m.startAnswer = { ok: false, status: 503, error: "try again" };
    const res = response();
    await handleAutomationWebhook(automation(), res, "desk", "org-1");
    expect(res.statusCode).toBe(503);
    expect(m.dispatched).toEqual([]);
  });
});

describe("forwardResult to a claw-auth target", () => {
  const url = "https://auth.example.internal/claw/api/v1/internal/desk-canvas/callback/cv-1";

  it("posts as the run its row names", async () => {
    m.runs.set("sess-auto-1", { userId: "agent", agentSlug: "desk" });
    await forwardResult(url, { sessionId: "sess-auto-1", status: "completed" }, "# done");
    expect(m.ownCallbacks).toEqual([
      { run: { sessionId: "sess-auto-1", userId: "agent", agentSlug: "desk" }, url, body: expect.objectContaining({ sessionId: "sess-auto-1", result: "# done" }) },
    ]);
  });

  it("drops a result whose session has no run row", async () => {
    await forwardResult(url, { sessionId: "sess-none", status: "completed" }, "# done");
    expect(m.ownCallbacks).toEqual([]);
  });
});

describe("handleAutomationWebhook: a run limited to the tools its workflow step allows", () => {
  const limit = { subagents: ["spaces"], direct: [], custom: [], callableAgents: [], skills: [], collections: [], allKnowledge: false };

  it("starts the run with the limit in its agentConfig, where start-run narrows it", async () => {
    await handleAutomationWebhook(automation({ allowedTools: { subagents: ["spaces"] } }), response(), "desk", "org-1");
    expect((m.dispatched[0]!.body["agentConfig"] as Record<string, unknown>)["runToolLimit"]).toEqual(limit);
  });

  it("refuses a limit that is not one, rather than run with all the agent's tools", async () => {
    for (const allowedTools of ["all", { subagents: "spaces" }, { direct: [1] }]) {
      const res = response();
      await handleAutomationWebhook(automation({ allowedTools }), res, "desk", "org-1");
      expect(res.statusCode).toBe(400);
    }
    expect(m.dispatched).toEqual([]);
  });

  it("starts a run with no limit as before", async () => {
    await handleAutomationWebhook(automation(), response(), "desk", "org-1");
    expect((m.dispatched[0]!.body["agentConfig"] as Record<string, unknown> | undefined)?.["runToolLimit"]).toBeUndefined();
  });
});
