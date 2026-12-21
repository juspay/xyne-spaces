import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response, Router } from "express";

/**
 * Agent views that name an agent (runs export, awakening metrics, the agent index, the Spaces
 * channel picker) and run delivery targets, against an in-memory prisma running the real
 * backstop. Org 1: A owns private agent "helper" (id ag-1); B is another member; M is an agent
 * admin. C is in org 2. Only A is in Spaces channel "chan-a".
 */

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, any>>>,
  agentAdmins: new Set<string>(),
  members: new Map<string, string[]>(),
  raw: [] as Array<{ text: string; values: unknown[] }>,
  /** Rows a raw read answers, by a fragment of its SQL. */
  rawRows: [] as Array<{ match: string; rows: unknown[] }>,
  posted: [] as unknown[],
  usagePatterns: vi.fn(async () => ({ content: "patterns" })),
  detail: vi.fn(async () => ({ status: { agentId: "ag-1" } })),
}));

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({}) } }));
vi.mock("../middleware/agent-acl.js", () => ({
  isAgentAdmin: vi.fn(async (userId: string, orgId: string) => state.agentAdmins.has(`${orgId}|${userId}`)),
  isOrgAdmin: vi.fn(async () => false),
  getRequesterId: (req: Request) => req.headers["x-user-id"] as string | undefined,
  getOrgId: (req: Request) => req.headers["x-org-id"] as string | undefined,
  getAgentEditAccess: vi.fn(async () => null),
  requireRequester: (req: Request) => req.headers["x-user-id"] as string,
}));
vi.mock("../middleware/require-auth.js", () => ({ requireAgentRun: (_q: unknown, _s: unknown, next: () => void) => next() }));
vi.mock("../lib/users-jit.js", () => ({ userIdAliasesFor: vi.fn(async (id: string) => [id]) }));
vi.mock("../lib/conversation-access.js", () => ({ baseConversationId: (id: string) => id, checkConversationAccess: vi.fn(async () => "unknown") }));
// Spaces answers /api/channels/claw to the delivering agent's bot only (acl/policies/spaces-target.ts).
vi.mock("xyne-claw-shared/mcp/spaces-api/channels", () => ({
  listChannels: vi.fn(async (params: { ids?: string[]; memberUserId?: string }, auth?: { agentToken?: string }) => {
    if (!auth?.agentToken) throw new Error("Spaces API 401");
    return {
      channels: (params.ids ?? []).filter((id) => (state.members.get(id) ?? []).includes(params.memberUserId ?? "")).map((id) => ({ id })),
      hasMore: false,
    };
  }),
}));
vi.mock("../surfaces/spaces/user-auth.js", () => ({
  clawAgentIdForSlug: async (slug: string | undefined, orgId: string | undefined) =>
    (state.tables["Agent"] ?? []).find((a) => a["slug"] === slug && a["orgId"] === orgId)?.["id"] ?? null,
  resolveSpacesAccess: async (_userId: string, _ws: unknown, access: { clawAgentId?: string | null }) =>
    access.clawAgentId ? { agentToken: `bot-of-${access.clawAgentId}` } : null,
}));
vi.mock("../lib/spaces-api.js", () => ({
  spacesAppFetch: vi.fn(async (_path: string, body: unknown) => { state.posted.push(body); return { conversationId: "c2", messageId: "m2" }; }),
  spacesAppFetchGet: vi.fn(async () => ({ items: [{ id: "chan-bot", name: "bot-only", scopeType: "DEFAULT" }] })),
}));
vi.mock("../lib/spaces-bot.js", () => ({ getAgentBotAuth: vi.fn(async () => ({ botUserId: "bot" })) }));
vi.mock("../lib/spaces-db.js", () => ({
  getDmChannelForUserAndAgent: vi.fn(async () => null),
  requestWorkspaceHint: () => undefined,
}));
vi.mock("../services/storageService.js", () => ({ gcsService: { listFiles: vi.fn(async () => []) } }));
vi.mock("../lib/session-export.js", () => ({
  renderClaudeCodeJsonl: () => "jsonl",
  renderMarkdown: () => "md",
  renderClaudeProjectZip: vi.fn(async () => Buffer.from("zip")),
}));
vi.mock("../repositories/index.js", () => ({
  agentRunRepository: {
    listByUser: vi.fn(async (ids: string[]) => (state.tables["AgentRun"] ?? []).filter((r) => ids.includes(r["userId"]))),
    findBySessionId: vi.fn(async () => null),
  },
  agentRepository: {
    findBySlugWithRelations: vi.fn(async (slug: string, orgId: string) =>
      (state.tables["Agent"] ?? []).find((a) => a["slug"] === slug && a["orgId"] === orgId) ? { slug, name: slug, systemPrompt: "secret prompt", skills: [] } : null),
  },
}));
vi.mock("../services/agent-index/index.js", () => ({
  agentIndexBankConfig: vi.fn(async () => ({})),
  agentIndexBankId: () => "bank",
  agentIndexDetail: state.detail,
  findAgents: vi.fn(async () => [{ slug: "helper" }, { slug: "global-bot" }]),
  orgIndexCoverage: vi.fn(async () => ({ indexed: 2 })),
  rebuildOrgIndex: vi.fn(),
  syncAgentToIndex: vi.fn(),
}));
vi.mock("../services/usage-patterns/index.js", () => ({
  activeAgents: vi.fn(), allOrgAgents: vi.fn(), getUsagePatternFile: state.usagePatterns,
  startUsagePatternSynthesis: vi.fn(), usagePatternJob: () => null, weekBucket: () => "w", writeUsagePatternFile: vi.fn(),
}));
vi.mock("../queue/usage-pattern-queue.js", () => ({ enqueueUsagePatternSync: vi.fn() }));
vi.mock("../lib/metrics-core.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/metrics-core.js")>()),
  resolveRequestWindow: vi.fn(async (req: Request) => ({
    window: { userFilter: (await import("@prisma/client")).Prisma.empty, orgFilter: (await import("@prisma/client")).Prisma.empty, orgId: req.headers["x-org-id"], allOrgs: false },
    scope: { requesterId: req.headers["x-user-id"], isAdmin: false },
    days: 7,
    agentSlugs: [],
  })),
}));
// Agent visibility is acl/policies/agent.ts's (its relation filters are beyond the testkit).
const visible = vi.hoisted(() => (p: { userId: string; ids: string[]; orgId?: string }, a: Record<string, any>) =>
  a["orgId"] === p.orgId && (a["scope"] === "global" || p.ids.includes(a["ownerUserId"]) || state.agentAdmins.has(`${p.orgId}|${p.userId}`)));
vi.mock("../acl/policies/agent.js", () => {
  const find = (p: { orgId?: string }, slug: string) => (state.tables["Agent"] ?? []).find((a) => a["orgId"] === p.orgId && a["slug"] === slug);
  return {
    see: async (p: any, slug: string) => { const a = find(p, slug); return !!a && visible(p, a); },
    invoke: async (p: any, slug: string) => { const a = find(p, slug); return !!a && (a["scope"] === "global" || p.ids.includes(a["ownerUserId"])); },
    edit: async (p: any, slug: string) => { const a = find(p, slug); return !!a && (p.ids.includes(a["ownerUserId"]) || state.agentAdmins.has(`${p.orgId}|${p.userId}`)); },
    ownRun: () => false,
    exportOf: async (p: any, slug: string, req: any) => {
      const a = find(p, slug);
      if (!a) return false;
      return req.query["format"] === "claude-project" ? p.ids.includes(a["ownerUserId"]) || state.agentAdmins.has(`${p.orgId}|${p.userId}`) : visible(p, a);
    },
  };
});
vi.mock("../acl/policies/agent-list.js", () => ({
  visibleWhere: async (p: any) => (p.orgId ? { id: { in: (state.tables["Agent"] ?? []).filter((a) => visible(p, a)).map((a) => a["id"]) } } : null),
  visibleSlugs: async (p: any) => new Set((state.tables["Agent"] ?? []).filter((a) => visible(p, a)).map((a) => a["slug"])),
  seeById: async (p: any, id: string) => (state.tables["Agent"] ?? []).some((a) => a["id"] === id && visible(p, a)),
}));
vi.mock("../db.js", async () => {
  const { memoryDb } = await import("../acl/memory-db.testkit.js");
  const db = memoryDb(new Proxy({}, {
    get: (_t, model: string) => state.tables[model],
    set: (_t, model: string, rows) => { state.tables[model] = rows; return true; },
  }) as never);
  // Raw reads (tagged template): record each query's values (nested Sql flattened) for the asserts.
  const { Prisma } = await import("@prisma/client");
  const prisma = new Proxy(db.client, {
    get: (target, name) => typeof name === "string" && name.startsWith("$query")
      ? async (strings: TemplateStringsArray, ...values: unknown[]) => {
          const sql = Prisma.sql(strings, ...values);
          state.raw.push({ text: sql.sql, values: sql.values });
          return state.rawRows.find((r) => sql.sql.includes(r.match))?.rows ?? [];
        }
      : (target as Record<string | symbol, unknown>)[name],
  });
  return { prisma };
});

const { runAs } = await import("../acl/principal.js");
type Principal = import("../acl/principal.js").Principal;
const { runsRouter } = await import("./runs.js");
const { metricsRouter } = await import("./metrics.js");
const { agentIndexRouter } = await import("./agent-index.js");
const { spacesRouter } = await import("./spaces.js");

const ORG1 = "org-1";
const user = (userId: string, orgId = ORG1): Principal => ({ kind: "user", userId, ids: [userId], orgId });
const A = user("user-a");
const B = user("user-b");
const M = user("user-m");
const C = user("user-c", "org-2");

async function call(
  router: Router,
  p: Principal,
  method: string,
  url: string,
  body: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Promise<{ status: number; body: Record<string, any> }> {
  const send = () => new Promise<{ status: number; body: Record<string, any> }>((resolve, reject) => {
    let statusCode = 200;
    const req = {
      method, url, originalUrl: url, body,
      headers: { "x-user-id": p.kind === "service" ? undefined : p.userId, "x-org-id": p.kind === "service" ? undefined : p.orgId, ...headers },
      query: Object.fromEntries(new URL(url, "http://test").searchParams),
    } as unknown as Request;
    const res = {
      headersSent: false,
      status(code: number) { statusCode = code; return this; },
      setHeader() { return this; },
      set() { return this; },
      send(payload: unknown) { resolve({ status: statusCode, body: { sent: payload } }); return this; },
      json(payload: Record<string, any>) { resolve({ status: statusCode, body: payload }); return this; },
    } as unknown as Response;
    (router as unknown as { handle: (req: Request, res: Response, next: (err?: unknown) => void) => void })
      .handle(req, res, (err?: unknown) => (err ? reject(err) : resolve({ status: 404, body: {} })));
  });
  return runAs(p, send);
}

beforeEach(() => {
  state.agentAdmins = new Set([`${ORG1}|user-m`]);
  state.members = new Map([["chan-a", ["spaces-a"]]]);
  state.raw = [];
  state.rawRows = [];
  state.posted = [];
  state.usagePatterns.mockClear();
  state.tables = {
    Conversation: [
      { id: "chat-a", ownerUserId: "user-a", orgId: ORG1, kind: "direct" },
      { id: "chat-b", ownerUserId: "user-b", orgId: ORG1, kind: "direct" },
    ],
    Agent: [
      { id: "ag-1", slug: "helper", orgId: ORG1, scope: "personal", ownerUserId: "user-a", name: "Helper", spacesAppId: "app-1" },
      { id: "ag-2", slug: "global-bot", orgId: ORG1, scope: "global", ownerUserId: "user-m", name: "Bot", spacesAppId: "app-2", isDefault: true },
    ],
    AgentRun: [
      { id: "r1", sessionId: "sess-a", userId: "user-a", orgId: ORG1, agentSlug: "helper", conversationId: "chat-a", task: "t", result: "r", startedAt: new Date() },
      { id: "r2", sessionId: "sess-b", userId: "user-b", orgId: ORG1, agentSlug: "helper", conversationId: "chat-b", task: "t", result: "r", startedAt: new Date() },
    ],
  };
});

describe("GET /runs/session/export (runs.ts:417)", () => {
  it("hands the agent's prompt and skills (claude-project) only to those who may edit it", async () => {
    const url = "/session/export?conversationId=chat-b&agentSlug=helper&format=claude-project";
    expect((await call(runsRouter, B, "GET", url)).status).toBe(404);
    expect((await call(runsRouter, C, "GET", url)).status).toBe(404);
    const own = await call(runsRouter, A, "GET", "/session/export?conversationId=chat-a&agentSlug=helper&format=claude-project");
    expect(own.status).toBe(200);
  });

  it("a plain export still needs an agent the person may see", async () => {
    expect((await call(runsRouter, B, "GET", "/session/export?conversationId=chat-b&agentSlug=helper")).status).toBe(404);
    expect((await call(runsRouter, B, "GET", "/session/export?conversationId=chat-b&agentSlug=global-bot")).status).not.toBe(404);
    // Another person's conversation in the same org: not theirs to read.
    expect((await call(runsRouter, B, "GET", "/session/export?conversationId=chat-a&agentSlug=global-bot")).status).toBe(404);
  });
});

describe("POST /runs/:sessionId/share (runs.ts:550)", () => {
  it("posts only into a channel the owner is in, and only their own run", async () => {
    const session = { cookie: "spaces=1", "x-spaces-user-id": "spaces-a" };
    expect((await call(runsRouter, A, "POST", "/sess-a/share", { channelId: "chan-x" }, session)).status).toBe(404);
    expect((await call(runsRouter, A, "POST", "/sess-a/share", { channelId: "chan-a" })).status).toBe(404);
    expect((await call(runsRouter, B, "POST", "/sess-a/share", { channelId: "chan-a" }, session)).status).toBe(404);
    expect(state.posted).toEqual([]);
    expect((await call(runsRouter, A, "POST", "/sess-a/share", { channelId: "chan-a" }, session)).status).toBe(200);
    expect(state.posted).toHaveLength(1);
  });
});

describe("awakening metrics (metrics.ts:760, 909)", () => {
  it("rolls up only the agents the caller may see", async () => {
    await call(metricsRouter, B, "GET", "/awakening");
    expect(state.raw.length).toBeGreaterThan(0);
    for (const q of state.raw) expect(q.values).toContainEqual(["ag-2"]);
    state.raw = [];
    await call(metricsRouter, M, "GET", "/awakening");
    for (const q of state.raw) expect(q.values).toContainEqual(["ag-1", "ag-2"]);
  });

  it("pages a private agent's wake history only for those who may see it", async () => {
    expect((await call(metricsRouter, B, "GET", "/awakening/ag-1/runs")).status).toBe(404);
    expect((await call(metricsRouter, C, "GET", "/awakening/ag-1/runs")).status).toBe(404);
    expect(state.raw).toEqual([]);
    expect((await call(metricsRouter, A, "GET", "/awakening/ag-1/runs")).status).toBe(200);
  });

  it("links a wake's transcript to the chat page only when its conversation is a chat", async () => {
    const wake = (id: string, conversationId: string | null) => ({
      id, kind: "heartbeat", outcome: "completed", skip_reason: null, event_count: 1, injections_used: 0, session_id: `s-${id}`,
      conversation_id: conversationId, run_status: "completed", window_start_ms: 0n, window_end_ms: 1n, started_at: new Date(), completed_at: null,
    });
    state.rawRows = [
      { match: "LIMIT", rows: [wake("w-1", "awaken_ag-1_1"), wake("w-2", "chat-1"), wake("w-3", null)] },
      { match: "COUNT(*)", rows: [{ count: 3n }] },
    ];
    const res = await call(metricsRouter, A, "GET", "/awakening/ag-1/runs");
    expect(res.body["runs"].map((r: { opensInChat: boolean }) => r.opensInChat)).toEqual([false, true, false]);
  });
});

describe("agent index (agent-index.ts:60, 75, 118, 396)", () => {
  it("the org-wide overview is an agent admin's", async () => {
    expect((await call(agentIndexRouter, B, "GET", "/overview")).status).toBe(404);
    expect((await call(agentIndexRouter, M, "GET", "/overview")).status).toBe(200);
  });

  it("a private agent's entries and usage patterns are not readable by another member or org", async () => {
    for (const p of [B, C]) {
      expect((await call(agentIndexRouter, p, "GET", "/agents/helper")).status).toBe(404);
      expect((await call(agentIndexRouter, p, "GET", "/agents/helper/usage-patterns")).status).toBe(404);
    }
    expect(state.usagePatterns).not.toHaveBeenCalled();
    expect((await call(agentIndexRouter, A, "GET", "/agents/helper/usage-patterns")).status).toBe(200);
  });

  it("search returns only the agents the caller may see", async () => {
    const res = await call(agentIndexRouter, B, "POST", "/search", { need: "help" });
    expect(res.body["data"]["matches"]).toEqual([{ slug: "global-bot" }]);
  });
});

describe("GET /spaces/channels (spaces.ts:81)", () => {
  it("lends no private agent's bot to another member", async () => {
    expect((await call(spacesRouter, B, "GET", "/channels?agentSlug=helper")).status).toBe(404);
    expect((await call(spacesRouter, A, "GET", "/channels?agentSlug=helper")).status).toBe(200);
  });
});
