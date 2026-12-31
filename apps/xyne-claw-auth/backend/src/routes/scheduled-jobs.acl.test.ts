import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

/**
 * Scheduled jobs against an in-memory prisma running the real ACL backstop and the real
 * scheduled-job and spaces-target policies. Org 1: A owns agent "helper" (private) and job
 * "job-a" on it; D has an EDITOR share on "helper"; B is another member; M is an agent admin.
 * C is in org 2. A is a member of Spaces channel "chan-a"; nobody in org 1 is in "chan-x".
 */

const state = vi.hoisted(() => ({
  replaced: undefined as string | undefined,
  tables: {} as Record<string, Array<Record<string, any>>>,
  agentAdmins: new Set<string>(),
  members: new Map<string, string[]>(),
  enqueued: [] as unknown[],
  finalized: [] as unknown[],
  messages: [] as unknown[],
  stored: [] as Array<{ userId: string; kind: string; jobId: string; source: Record<string, unknown>; base?: number }>,
  cards: [] as Array<Record<string, any>>,
  cardFails: false,
  homeWorkspace: null as string | null,
  sessions: {} as Record<string, Record<string, unknown>>,
}));

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../middleware/agent-acl.js", () => ({
  isAgentAdmin: vi.fn(async (userId: string, orgId: string) => state.agentAdmins.has(`${orgId}|${userId}`)),
  isOrgAdmin: vi.fn(async () => false),
  getRequesterId: (req: Request) => req.headers["x-user-id"] as string | undefined,
  getOrgId: (req: Request) => req.headers["x-org-id"] as string | undefined,
}));
vi.mock("../middleware/require-auth.js", () => ({
  requireAgentRun: vi.fn(async (_req: unknown, res: Response) => { res.status(401).json({ success: false }); }),
  requireResultToken: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  resultRun: vi.fn(),
}));
vi.mock("../lib/service-assertion.js", () => ({ requireRuntime: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock("../lib/users-jit.js", () => ({
  findUserByAnyId: vi.fn(async (id: string) => (state.tables["User"] ?? []).find((u) => u["id"] === id) ?? null),
  userIdAliasesFor: vi.fn(async (id: string) => [id]),
  resolveCanonicalUserIdOrSelf: vi.fn(async (id: string) => id),
  spacesUserIdForClawUser: vi.fn(async (id: string) => id),
}));
vi.mock("../lib/spaces-db.js", async (original) => ({
  ...(await original<object>()),
  getWorkspaceIdForUser: vi.fn(async () => state.homeWorkspace),
  requestWorkspaceHint: (req: Request) => req.headers["x-spaces-workspace-id"] as string | undefined,
}));
vi.mock("../lib/conversation-access.js", () => ({
  baseConversationId: (id: string) => id.split("__branch__")[0],
  checkConversationAccess: vi.fn(async () => "unknown"),
}));
vi.mock("xyne-claw-shared/mcp/spaces-api/channels", () => ({
  // An app-login route: only an agent's bot token gets an answer.
  listChannels: vi.fn(async (params: { ids: string[]; memberUserId: string }, auth?: { agentToken?: string }) => {
    if (!auth?.agentToken) throw new Error("Spaces API 401");
    return { channels: params.ids.filter((id) => (state.members.get(id) ?? []).includes(params.memberUserId)).map((id) => ({ id })), hasMore: false };
  }),
}));
vi.mock("../queue/scheduled-jobs-queue.js", () => ({
  enqueueDelayedJob: vi.fn(async (data: unknown) => { state.enqueued.push(data); return "bull-1"; }),
  enqueueCronJob: vi.fn(async () => undefined),
  cancelJob: vi.fn(async () => undefined),
  cancelCronJob: vi.fn(async () => undefined),
}));
vi.mock("../queue/run-recovery-worker.js", () => ({ handleRunCompletion: vi.fn(async () => null), isReplacedRun: async (id: string) => state.replaced === id }));
vi.mock("../repositories/index.js", () => ({
  agentRunRepository: {
    withOpenScope: async (rows: unknown) => rows,
    finalize: async (_sid: string, data: unknown) => void state.finalized.push(data),
    findBySessionId: async (sessionId: string) => (state.tables["AgentRun"] ?? []).find((r) => r["sessionId"] === sessionId) ?? null,
  },
  chatMessageRepository: { create: async (data: unknown) => (state.messages.push(data), { id: "msg-1" }) },
}));
vi.mock("../repositories/agentRunRepository.js", () => ({ clawMetricsFields: () => ({}) }));
vi.mock("../lib/spaces-api.js", () => ({ spacesAppFetch: vi.fn(), spacesAppFetchMultipart: vi.fn() }));
// The channel check asks Spaces as the delivering agent's bot (acl/policies/spaces-target.ts).
vi.mock("../surfaces/spaces/user-auth.js", () => ({
  resolveAgentSpacesAuth: vi.fn(),
  clawAgentIdForSlug: async (slug: string | undefined, orgId: string | undefined) =>
    (state.tables["Agent"] ?? []).find((a: Record<string, unknown>) => a["slug"] === slug && a["orgId"] === orgId)?.["id"] ?? null,
  resolveSpacesAccess: async (_userId: string, _ws: unknown, access: { clawAgentId?: string | null }) =>
    access.clawAgentId ? { agentToken: `bot-of-${access.clawAgentId}` } : null,
}));
vi.mock("../lib/mention-lookups.js", () => ({ buildSpacesMentionLookups: vi.fn() }));
// The data plane holds each text: here it hands back a marker and keeps what it was given.
vi.mock("../lib/data-plane.js", () => ({
  storeText: vi.fn(async (actor: { userId: string }, kind: string, row: { jobId: string }, source: Record<string, unknown>, opts: { base?: number }) => {
    state.stored.push({ userId: actor.userId, kind, jobId: row.jobId, source, ...(opts.base ? { base: opts.base } : {}) });
    return { marker: `⟦text:t_${String(state.stored.length).padStart(24, "0")}⟧` };
  }),
}));
vi.mock("./texts.js", async () => {
  const { z } = await import("zod");
  const { HttpError } = await import("../lib/http.js");
  return {
    TextInput: z.union([z.string(), z.object({ box: z.unknown(), deviceSignature: z.string(), base: z.number().optional() }).strict()]),
    ROW_ID: /^c[0-9a-f]{24}$/,
    newRowId: () => "cabcdefabcdefabcdefabcdef",
    // A browser's string is refused; a box goes as it came.
    textSource: (_req: unknown, input: string | { box: unknown; deviceSignature: string; base?: number }) => {
      if (typeof input === "string") throw new HttpError(400, "Seal this text in the browser", "seal-in-browser");
      return { source: { box: input.box, deviceSignature: input.deviceSignature }, ...(input.base ? { base: input.base } : {}) };
    },
  };
});
vi.mock("./design-shares.js", () => ({ designShareUrl: vi.fn() }));
vi.mock("../lib/scheduled-job-card.js", async (importOriginal) => ({ ...(await importOriginal<object>()), deliverToJobThread: vi.fn() }));
vi.mock("../lib/spaces-bot.js", () => ({ getAgentBotAuth: vi.fn(async () => ({ botUserId: "bot-1" })) }));
vi.mock("../lib/session-context.js", () => ({ resolveSessionContext: vi.fn(async (id: string) => state.sessions[id] ?? null) }));
vi.mock("../lib/card-signing.js", () => ({ sealCard: (flow: unknown) => flow }));
vi.mock("../surfaces/spaces/client.js", () => ({
  spacesAppFetch: vi.fn(async () => ({ channelId: "dm-1" })),
  spacesBot: vi.fn(async (_path: string, { body }: { body: Record<string, any> }) => {
    if (state.cardFails) throw new Error("Spaces is down");
    state.cards.push(body);
  }),
}));
vi.mock("../lib/reveal-answer.js", () => ({ revealAnswerKeepFiles: (_req: unknown, _res: unknown, next: () => void) => next() }));
// Agent visibility is acl/policies/agent.ts's (its relation filters are beyond the testkit).
vi.mock("../acl/policies/agent.js", () => {
  const find = (p: { orgId?: string }, slug: string) => (state.tables["Agent"] ?? []).find((a) => a["orgId"] === p.orgId && a["slug"] === slug);
  const editor = (a: Record<string, any>, ids: string[]) => (state.tables["AgentShare"] ?? []).some((s) => s["agentId"] === a["id"] && ids.includes(s["userId"]));
  return {
    invoke: async (p: { ids: string[]; orgId?: string }, slug: string) => {
      const a = find(p, slug);
      return !!a && (a["scope"] === "global" || p.ids.includes(a["ownerUserId"]) || editor(a, p.ids));
    },
    edit: async (p: { userId: string; ids: string[]; orgId?: string }, slug: string) => {
      const a = find(p, slug);
      return !!a && (p.ids.includes(a["ownerUserId"]) || editor(a, p.ids) || state.agentAdmins.has(`${p.orgId}|${p.userId}`));
    },
    ownRun: (p: { kind: string; agentSlug?: string }, slug: string) => p.kind === "run" && p.agentSlug === slug,
    // The real one filters on the shares relation; the in-memory store matches by the share rows.
    editableWhere: (p: { ids: string[]; orgId: string }) => {
      const shared = (state.tables["AgentShare"] ?? []).filter((s) => p.ids.includes(s["userId"] as string)).map((s) => s["agentId"]);
      return { orgId: p.orgId, OR: [{ ownerUserId: { in: p.ids } }, { id: { in: shared } }] };
    },
  };
});
vi.mock("../db.js", async () => {
  const { memoryDb } = await import("../acl/memory-db.testkit.js");
  const db = memoryDb(new Proxy({}, {
    get: (_t, model: string) => state.tables[model],
    set: (_t, model: string, rows) => { state.tables[model] = rows; return true; },
  }) as never);
  return { prisma: db.client };
});

const { runAs } = await import("../acl/principal.js");
const { scheduledJobOnCard } = await import("xyne-claw-shared");
type Principal = import("../acl/principal.js").Principal;
const { handleScheduledJobResult, scheduledJobsRouter } = await import("./scheduled-jobs.js");
const { getAgentBotAuth } = await import("../lib/spaces-bot.js");
const { deliverToJobThread } = await import("../lib/scheduled-job-card.js");

const ORG1 = "org-1";
const ORG2 = "org-2";
const user = (userId: string, orgId = ORG1): Principal => ({ kind: "user", userId, ids: [userId], orgId });
const A = user("user-a");
const B = user("user-b");
const D = user("user-d");
const M = user("user-m");
const C = user("user-c", ORG2);

async function call(
  p: Principal,
  method: string,
  url: string,
  body: Record<string, unknown> = {},
  headers: Record<string, string> = {},
  session?: { agentSlug: string | undefined },
): Promise<{ status: number; body: Record<string, any> }> {
  const send = () => new Promise<{ status: number; body: Record<string, any> }>((resolve, reject) => {
    let statusCode = 200;
    const req = {
      method,
      url,
      originalUrl: url,
      path: new URL(url, "http://test").pathname,
      headers: { "x-user-id": p.kind === "service" ? undefined : p.userId, "x-org-id": p.kind === "service" ? undefined : p.orgId, ...headers },
      body,
      query: Object.fromEntries(new URL(url, "http://test").searchParams),
      ...(session ? { session } : {}),
    } as unknown as Request;
    const res = {
      headersSent: false,
      status(code: number) { statusCode = code; return this; },
      setHeader() { return this; },
      json(payload: Record<string, any>) { resolve({ status: statusCode, body: payload }); return this; },
    } as unknown as Response;
    (scheduledJobsRouter as unknown as { handle: (req: Request, res: Response, next: (err?: unknown) => void) => void })
      .handle(req, res, (err?: unknown) => {
        if (err && typeof err === "object" && "status" in err) resolve({ status: (err as { status: number }).status, body: {} });
        else if (err) reject(err);
        else resolve({ status: 404, body: {} });
      });
  });
  return runAs(p, send);
}

const session = (spacesUserId: string) => ({ cookie: "spaces=1", "x-spaces-user-id": spacesUserId });
const box = (text: string) => ({ box: { keyId: "k", epk: "e", sealed: text }, deviceSignature: "sig" });
const ROW = "cabcdefabcdefabcdefabcdef";
const create = (over: Record<string, unknown> = {}) => ({ agentSlug: "helper", task: box("digest"), id: ROW, type: "once", delayMs: 60_000, ...over });
/** As a run's schedule tool sends it: plain words. */
const asked = (over: Record<string, unknown> = {}) => create({ task: "digest", id: undefined, ...over });

beforeEach(() => {
  state.stored = [];
  state.agentAdmins = new Set([`${ORG1}|user-m`]);
  state.members = new Map([["chan-a", ["spaces-a", "spaces-b"]]]);
  state.enqueued = [];
  state.cards = [];
  state.cardFails = false;
  state.homeWorkspace = null;
  state.sessions = {};
  state.tables = {
    User: [{ id: "user-a", orgId: ORG1 }, { id: "user-b", orgId: ORG1 }, { id: "user-c", orgId: ORG2 }],
    Agent: [
      { id: "ag-1", slug: "helper", name: "Helper", orgId: ORG1, scope: "personal", ownerUserId: "user-a" },
      { id: "ag-2", slug: "global-bot", orgId: ORG1, scope: "global", ownerUserId: "user-m" },
    ],
    AgentShare: [{ id: "sh-1", agentId: "ag-1", userId: "user-d", role: "EDITOR" }],
    ScheduledJob: [{
      id: "job-a", userId: "user-a", orgId: ORG1, agentSlug: "helper", task: "A's prompt", context: null, type: "cron",
      status: "active", cronExpression: "0 9 * * *", delayMs: null, targetChannelId: null, channelId: null, conversationId: null,
    }],
    Conversation: [{ id: "chat-of-a", ownerUserId: "user-a", orgId: ORG1, kind: "direct" }],
    UserSurfaceIdentity: [
      { id: "usi-a", surfaceId: "spaces", surfaceWorkspaceId: "ws-1", surfaceUserId: "spaces-a", userId: "user-a", orgId: ORG1, status: "ACTIVE" },
    ],
  };
});

const jobs = () => state.tables["ScheduledJob"]!;

describe("POST /scheduled-jobs (scheduled-jobs.ts:395)", () => {
  it("schedules the owner's own agent into their own channel, conversation and workspace", async () => {
    const res = await call(A, "POST", "/", create({ channelId: "chan-a", conversationId: "chat-of-a", workspaceId: "ws-1" }), session("spaces-a"));
    expect(res.status).toBe(200);
    expect(jobs()).toHaveLength(2);
    expect(jobs()[1]).toMatchObject({ userId: "user-a", orgId: ORG1, channelId: "chan-a", conversationId: "chat-of-a", workspaceId: "ws-1" });
  });

  it("refuses a person's next schedule at 100 live ones, counting only their own", async () => {
    const held = (userId: string, status: string) => Array.from({ length: 100 }, (_, i) => ({ id: `${userId}-${status}-${i}`, userId, orgId: ORG1, agentSlug: "helper", status }));
    jobs().push(...held("user-b", "active"), ...held("user-a", "cancelled"));
    expect((await call(A, "POST", "/", create())).status).toBe(200);
    jobs().push(...held("user-a", "paused"));
    expect((await call(A, "POST", "/", create({ id: "cabcdefabcdefabcdefabcdee" }))).status).toBe(409);
  });

  it("refuses another member's private agent, and another org's caller, creating nothing", async () => {
    expect((await call(B, "POST", "/", create(), session("spaces-b"))).status).toBe(404);
    expect((await call(C, "POST", "/", create())).status).toBe(404);
    expect(jobs()).toHaveLength(1);
    expect(state.enqueued).toEqual([]);
  });

  it("refuses a channel the person is not in, or any channel without their own Spaces session", async () => {
    expect((await call(B, "POST", "/", create({ agentSlug: "global-bot", channelId: "chan-x" }), session("spaces-b"))).status).toBe(404);
    expect((await call(B, "POST", "/", create({ agentSlug: "global-bot", channelId: "chan-a" }))).status).toBe(404);
    expect(jobs()).toHaveLength(1);
    expect((await call(B, "POST", "/", create({ agentSlug: "global-bot", channelId: "chan-a" }), session("spaces-b"))).status).toBe(200);
  });

  it("refuses another person's conversation and a workspace the person is not in", async () => {
    expect((await call(B, "POST", "/", create({ agentSlug: "global-bot", conversationId: "chat-of-a" }))).status).toBe(404);
    expect((await call(B, "POST", "/", create({ agentSlug: "global-bot", workspaceId: "ws-1" }))).status).toBe(404);
    expect(jobs()).toHaveLength(1);
  });

  it("ignores an unverified workspace cookie for a workspace the person is not in", async () => {
    const res = await call(B, "POST", "/", create({ agentSlug: "global-bot" }), { cookie: "xyne_last_workspace=ws-1" });
    expect(res.status).toBe(200);
    expect(jobs()[1]!["workspaceId"]).toBeNull();
  });
});

describe("POST /scheduled-jobs from a run", () => {
  const runOf = (sessionId: string, workspaceId?: string): Principal =>
    ({ kind: "run", userId: "user-a", ids: ["user-a"], orgId: ORG1, sessionId, agentSlug: "helper", ...(workspaceId ? { workspaceId } : {}) });

  beforeEach(() => {
    state.tables["AgentRun"] = [
      // A Slack run: its channel is Slack's, and it has no workspace.
      { id: "ar-slack", sessionId: "sess-slack", userId: "user-a", orgId: ORG1, agentSlug: "helper", channelId: "slack-chan", conversationId: "slack-conv" },
      { id: "ar-ask", sessionId: "sess-ask", userId: "user-a", orgId: ORG1, agentSlug: "helper", channelId: "chan-ask", conversationId: "chat-ask" },
      // Another person's run in a channel A's runs are not in.
      { id: "ar-b", sessionId: "sess-b", userId: "user-b", orgId: ORG1, agentSlug: "helper", channelId: "chan-b", conversationId: "chat-b" },
    ];
  });

  it("schedules into its own run's channel and conversation without a workspace", async () => {
    state.homeWorkspace = "ws-home";
    const res = await call(runOf("sess-slack"), "POST", "/", asked({ channelId: "slack-chan", conversationId: "slack-conv" }));
    expect(res.status).toBe(200);
    expect(jobs()[1]).toMatchObject({ userId: "user-a", channelId: "slack-chan", conversationId: "slack-conv", workspaceId: "ws-home" });
  });

  it("needs its recorded workspace and the Spaces check for any other channel", async () => {
    expect((await call(runOf("sess-ask"), "POST", "/", asked({ channelId: "chan-a" }))).status).toBe(404);
    expect((await call(runOf("sess-ask", "ws-1"), "POST", "/", asked({ channelId: "chan-x" }))).status).toBe(404);
    expect(jobs()).toHaveLength(1);
    expect((await call(runOf("sess-ask", "ws-1"), "POST", "/", asked({ channelId: "chan-a" }))).status).toBe(200);
  });

  it("waits for its person: the card shows the exact task, and nothing is enqueued", async () => {
    const res = await call(runOf("sess-ask", "ws-1"), "POST", "/", asked({ task: "  *digest* of <x>  ", context: " ctx ", channelId: "chan-ask", conversationId: "chat-ask" }));
    expect(res.body["data"]).toMatchObject({ status: "pending_approval" });
    expect(jobs()[1]).toMatchObject({ status: "pending_approval", userId: "user-a", workspaceId: "ws-1", task: expect.stringMatching(/^⟦text:/), context: expect.stringMatching(/^⟦text:/) });
    expect(state.stored.map((t) => t.source)).toMatchObject([{ plain: "*digest* of <x>" }, { plain: "ctx" }]);
    expect(state.enqueued).toEqual([]);
    const [card] = state.cards;
    expect(card).toMatchObject({ channelId: "chan-ask", conversationId: "chat-ask", workspaceId: "ws-1" });
    expect(card!["flow"].data).toMatchObject({ creatorUserId: "user-a", agentId: "ag-1" });
    expect(card!["flow"].data.conversationId).toBeUndefined();
    expect(scheduledJobOnCard(card!["flow"], "schedule-approve")).toEqual({ agentId: "ag-1", jobId: jobs()[1]!["id"], task: "*digest* of <x>", context: "ctx" });
    expect((await call(A, "PATCH", `/${String(jobs()[1]!["id"])}`, { task: "other" })).status).toBe(400);
    for (const p of [A, runOf("sess-ask", "ws-1")]) {
      expect((await call(p, "POST", `/${String(jobs()[1]!["id"])}/update`, { label: "other" })).status).toBe(400);
    }
  });

  it("a run renames an approved job but doesn't change its text", async () => {
    expect((await call(runOf("sess-ask", "ws-1"), "POST", "/job-a/update", { task: "other" })).status).toBe(400);
    expect((await call(runOf("sess-ask", "ws-1"), "POST", "/job-a/update", { label: "new" })).status).toBe(200);
    expect(jobs()[0]).toMatchObject({ task: "A's prompt", label: expect.stringMatching(/^⟦text:/) });
  });

  it("a one-time job can't be further away than an approval lasts", async () => {
    const day = 24 * 60 * 60 * 1000;
    const once = (delayMs: number) => asked({ type: "once", delayMs, cronExpression: undefined });
    expect((await call(runOf("sess-ask", "ws-1"), "POST", "/", once(90 * day))).status).toBe(400);
    expect((await call(runOf("sess-ask", "ws-1"), "POST", "/", once(80 * day))).status).toBe(200);
  });

  it("an agent's own run puts the card in the Spaces thread it is about, else schedules nothing", async () => {
    const agentRun: Principal = { kind: "run", userId: "agent", ids: ["agent"], orgId: ORG1, sessionId: "sess-auto", agentSlug: "helper", workspaceId: "ws-1" };
    expect((await call(agentRun, "POST", "/", asked())).status).toBe(400);
    state.sessions["sess-auto"] = { channelId: "chan-a", conversationId: "thread-1", workspaceId: "ws-1" };
    expect((await call(agentRun, "POST", "/", asked())).status).toBe(200);
    expect(jobs()).toHaveLength(2);
    expect(jobs()[1]).toMatchObject({ userId: "agent", status: "pending_approval", channelId: "chan-a", conversationId: "thread-1", task: "" });
    expect(state.stored).toEqual([]);
    expect(state.cards[0]!["flow"].data).toMatchObject({ creatorUserId: "agent", conversationId: "thread-1" });
    expect(state.enqueued).toEqual([]);
  });

  it("a run doesn't resume a paused job", async () => {
    jobs()[0]!["status"] = "paused";
    expect((await call(runOf("sess-ask", "ws-1"), "POST", "/job-a/resume")).status).toBe(403);
    expect(jobs()[0]!["status"]).toBe("paused");
    expect((await call(A, "POST", "/job-a/resume")).status).toBe(200);
  });

  it("schedules nothing when the card can't be posted", async () => {
    state.cardFails = true;
    expect((await call(runOf("sess-ask", "ws-1"), "POST", "/", asked())).status).toBe(502);
    expect(jobs()[1]!["status"]).toBe("cancelled");
  });

  it("can't name another run's channel", async () => {
    expect((await call(runOf("sess-ask", "ws-1"), "POST", "/", asked({ channelId: "chan-b" }))).status).toBe(404);
    expect((await call(runOf("sess-b"), "POST", "/", asked({ channelId: "chan-b" }))).status).toBe(404);
    expect(jobs()).toHaveLength(1);
  });
});

describe("a schedule's minimum interval", () => {
  const post = (cronExpression: string) => call(A, "POST", "/", create({ type: "cron", delayMs: undefined, cronExpression }));
  const patch = (cronExpression: string) => call(A, "PATCH", "/job-a", { cronExpression });

  it("refuses runs closer together than it, on create and on reschedule", async () => {
    for (const cron of ["* * * * *", "*/20 * * * *", "0-59 * * * *", "0,5,10 * * * *", "0/20 * * * *", "0,20 9 * * *", "0,45 0,23 * * 1,2", "0,45 0,23 1,31 * *", "0,59 0,23 1-29/2 * *", "0,45 0,23 1,L * *", "0,45 0,23 1 * 0-6", "0,45 0,23 * * 7L,1L", "0,45 0,23 * * 05L,1L", "0,45 0,23 1,LL * *", "*/45 * * * *", "*/30 * * * * *"]) {
      expect((await post(cron)).status, cron).toBe(400);
      expect((await patch(cron)).status, cron).toBe(400);
    }
    expect(jobs()).toHaveLength(1);
    expect(jobs()[0]!["cronExpression"]).toBe("0 9 * * *");
  });

  it("takes uneven schedules whose runs are far enough apart", async () => {
    const often = (value: number) => Array(300).fill(value).join(",");
    for (const cron of [`${often(0)} ${often(0)} ${often(9)} * * *`, "*/30 * * * *", "0,45 9 * * *", "0,0 9 * * *", "15,45 9-17 * * 1-5", "0 9,17 * * 1", "0,45 0,23 * * 1", "0,45 0,23 1 * *", "0,45 0,23 29 FEB *", "0,45 0,23 1-31/2,1-29/2 JAN *", "0,45 0,23 * FEB MON#5", "0,45 0,23 * * 5L", "50 23 * * *", "@daily"]) {
      expect((await patch(cron)).status, cron).toBe(200);
      expect(jobs()[0]!["cronExpression"], cron).toBe(cron);
    }
    expect((await post("0,45 9 * * *")).status).toBe(200);
  });
});

describe("PATCH /scheduled-jobs/:id (scheduled-jobs.ts:731)", () => {
  it("lets the owner point results at a channel they are in, not at one they aren't", async () => {
    expect((await call(A, "PATCH", "/job-a", { targetChannelId: "chan-x" }, session("spaces-a"))).status).toBe(404);
    expect(jobs()[0]!["targetChannelId"]).toBeNull();
    expect((await call(A, "PATCH", "/job-a", { targetChannelId: "chan-a" }, session("spaces-a"))).status).toBe(200);
    expect(jobs()[0]!["targetChannelId"]).toBe("chan-a");
  });

  it("is for the person: their run doesn't edit the job here", async () => {
    const run: Principal = { kind: "run", userId: "user-a", ids: ["user-a"], orgId: ORG1, sessionId: "sess-ask", agentSlug: "helper", workspaceId: "ws-1" };
    const before = { ...jobs()[0] };
    for (const body of [{ replyMode: "channel" }, { targetChannelId: "chan-a" }, { cronExpression: "0 10 * * *" }]) {
      const refused = await call(run, "PATCH", "/job-a", body);
      expect(refused.status).toBe(403);
    }
    expect(jobs()[0]).toEqual(before);
    expect((await call(A, "PATCH", "/job-a", { replyMode: "channel" })).status).toBe(200);
  });

  it("is the owner's only: no member, editor, admin or other org edits it", async () => {
    for (const p of [B, D, M, C]) {
      expect((await call(p, "PATCH", "/job-a", { task: "hijacked" })).status).toBe(404);
    }
    expect(jobs()[0]!["task"]).toBe("A's prompt");
  });
});

describe("a job's texts", () => {
  const run = (userId: string): Principal => ({ kind: "run", userId, ids: [userId], orgId: ORG1, sessionId: "sess-x", agentSlug: "helper" });
  const MARKER = /^⟦text:t_[0-9a-f]{24}⟧$/;

  it("create puts task, context and label at the data plane under the job's slot and keeps only their markers", async () => {
    const res = await call(A, "POST", "/", create({ context: box("ctx"), label: box("lbl") }), session("spaces-a"));
    expect(res.status).toBe(200);
    expect(state.stored.map((t) => [t.kind, t.jobId, t.userId])).toEqual([["schedule-task", ROW, "user-a"], ["schedule-context", ROW, "user-a"], ["schedule-label", ROW, "user-a"]]);
    expect(jobs().find((j) => j["id"] === ROW)).toMatchObject({ task: expect.stringMatching(MARKER), context: expect.stringMatching(MARKER), label: expect.stringMatching(MARKER) });
  });

  it("a run's tool sends plain text, which the data plane takes under the agent's own reason", async () => {
    state.homeWorkspace = "ws-home";
    const res = await call(run("user-a"), "POST", "/", create({ task: "digest", label: "Daily", id: undefined }));
    expect(res.status).toBe(200);
    expect(state.stored.map((t) => t.source)).toEqual([{ plain: "digest", reason: "agent-schedule" }, { plain: "Daily", reason: "agent-schedule" }]);
    expect(jobs()[1]!["task"]).toMatch(MARKER);
  });

  it("refuses a browser's plain text and a sealed one with no intake row id, creating nothing", async () => {
    expect((await call(A, "POST", "/", create({ task: "digest" }), session("spaces-a"))).status).toBe(400);
    expect((await call(A, "POST", "/", create({ id: undefined }), session("spaces-a"))).status).toBe(400);
    expect(jobs()).toHaveLength(1);
    expect(state.stored).toEqual([]);
  });

  it("PATCH puts a changed text on the version it was edited on, clears an empty context, and refuses an empty task", async () => {
    const res = await call(A, "PATCH", "/job-a", { task: { ...box("new"), base: 2 }, context: "" });
    expect(res.status).toBe(200);
    expect(state.stored).toEqual([expect.objectContaining({ kind: "schedule-task", jobId: "job-a", userId: "user-a", base: 2 })]);
    expect(jobs()[0]).toMatchObject({ task: expect.stringMatching(MARKER), context: null });
    expect((await call(A, "PATCH", "/job-a", { task: "  " })).status).toBe(400);
  });

  it("PATCH puts no text when another field is refused", async () => {
    expect((await call(A, "PATCH", "/job-a", { task: box("new"), cronExpression: "not a cron" })).status).toBe(400);
    expect(state.stored).toEqual([]);
    expect(jobs()[0]!["task"]).toBe("A's prompt");
  });

  it("an editor or admin sees neither task, context nor label: only the owner can open them", async () => {
    jobs()[0]!["label"] = "⟦text:t_000000000000000000000009⟧";
    expect((await call(A, "GET", "/job-a")).body["data"]["label"]).toMatch(MARKER);
    expect((await call(D, "GET", "/job-a")).body["data"]["label"]).toBeNull();
  });

  it("a browser's sealed task is refused where a card would have to show it", async () => {
    const res = await call(A, "POST", "/", create({ replyMode: "channel", channelId: "chan-a", conversationId: "chat-of-a", workspaceId: "ws-1" }), session("spaces-a"));
    expect(res.status).toBe(400);
    expect(jobs()).toHaveLength(1);
    expect(state.stored).toEqual([]);
  });
});

describe("reading and controlling a job", () => {
  it("GET /:id: the owner sees the text, an editor or admin sees it without, others not at all", async () => {
    expect((await call(A, "GET", "/job-a")).body["data"]["task"]).toBe("A's prompt");
    for (const p of [D, M]) {
      const res = await call(p, "GET", "/job-a");
      expect(res.status).toBe(200);
      expect(res.body["data"]["task"]).toBeNull();
    }
    for (const p of [B, C]) expect((await call(p, "GET", "/job-a")).status).toBe(404);
  });

  it("GET /: lists a person's own jobs only, and another person's for an agent admin of their org", async () => {
    expect((await call(B, "GET", "/")).body["data"]).toEqual([]);
    expect((await call(B, "GET", "/?userId=user-a")).body["data"]).toEqual([]);
    expect((await call(M, "GET", "/?userId=user-a")).body["data"].map((j: { id: string }) => j.id)).toEqual(["job-a"]);
    expect((await call(C, "GET", "/?agentSlug=helper")).body["data"]).toEqual([]);
  });

  it("DELETE /:id: the owner or an agent admin of the org; a member or another org is refused", async () => {
    for (const p of [B, D, C]) expect((await call(p, "DELETE", "/job-a")).status).toBe(404);
    expect(jobs()[0]!["status"]).toBe("active");
    expect((await call(M, "DELETE", "/job-a")).status).toBe(200);
    expect(jobs()[0]!["status"]).toBe("cancelled");
  });
});

describe("a run listing jobs (GET / and /runs)", () => {
  const agentJob = (id: string, orgId: string, agentSlug: string) => ({
    id, userId: "agent", orgId, agentSlug, task: "t", context: null, type: "cron", status: "active",
    cronExpression: "0 9 * * *", delayMs: null, targetChannelId: null, channelId: null, conversationId: null,
  });
  const run = (userId: string, orgId: string | undefined, agentSlug: string): Principal =>
    ({ kind: "run", userId, ids: [userId], orgId, sessionId: `s-${userId}`, agentSlug });
  const noOrgHeader = { "x-org-id": "" };
  const ids = (res: { body: Record<string, any> }) => (res.body["data"] as Array<{ id: string }>).map((j) => j.id).sort();

  beforeEach(() => {
    state.tables["ScheduledJob"]!.push(agentJob("job-g1", ORG1, "helper"), agentJob("job-g2", ORG1, "global-bot"), agentJob("job-g3", ORG2, "helper"));
    state.tables["ScheduledJobRun"] = [
      { id: "r-1", scheduledJobId: "job-g1", createdAt: new Date(), scheduledJob: { orgId: ORG1 } },
      { id: "r-3", scheduledJobId: "job-g3", createdAt: new Date(), scheduledJob: { orgId: ORG2 } },
    ];
  });

  it("an agent's own run sees its own agent's jobs in its org, never another org's or agent's", async () => {
    const r = run("agent", ORG1, "helper");
    expect(ids(await call(r, "GET", "/", {}, noOrgHeader))).toEqual(["job-g1"]);
    expect(ids(await call(r, "GET", "/?agentSlug=global-bot", {}, noOrgHeader))).toEqual([]);
    expect(ids(await call(r, "GET", "/runs?agentSlug=helper", {}, noOrgHeader))).toEqual(["r-1"]);
    expect(ids(await call(r, "GET", "/runs?agentSlug=global-bot", {}, noOrgHeader))).toEqual([]);
  });

  it("a run with no org lists nothing", async () => {
    const r = run("agent", undefined, "helper");
    expect(ids(await call(r, "GET", "/", {}, noOrgHeader))).toEqual([]);
    expect(ids(await call(r, "GET", "/runs?agentSlug=helper", {}, noOrgHeader))).toEqual([]);
  });

  it("a person's run sees its person's jobs in its org", async () => {
    expect(ids(await call(run("user-a", ORG1, "helper"), "GET", "/", {}, noOrgHeader))).toEqual(["job-a"]);
  });
});

describe("a job's result (handleScheduledJobResult)", () => {
  /** The callback as asRun makes it (lib/run-callbacks.ts): acting as the session's own user. */
  const resultOf = (run: { sid: string; uid: string }, id: string, payload: Parameters<typeof handleScheduledJobResult>[2]) =>
    runAs({ kind: "run", userId: run.uid, ids: [run.uid], orgId: ORG1, sessionId: run.sid, agentSlug: "helper" }, () => handleScheduledJobResult(run, id, payload, payload));

  beforeEach(() => {
    state.tables["AgentRun"] = [
      { id: "ar-1", sessionId: "sess-job-a", userId: "user-a", orgId: ORG1, agentSlug: "helper", scheduledJobId: "job-a", rootSessionId: "sess-job-a" },
      { id: "ar-2", sessionId: "sess-chat-a", userId: "user-a", orgId: ORG1, agentSlug: "helper", scheduledJobId: null, rootSessionId: "sess-chat-a" },
      // A recovery retry's row, written before its dispatch with its root's binding copied.
      { id: "ar-3", sessionId: "sess-retry", userId: "user-a", orgId: ORG1, agentSlug: "helper", scheduledJobId: "job-a", rootSessionId: "sess-job-a" },
    ];
  });

  it("takes the run the scheduler started for this job, or a recovery retry of it", async () => {
    expect((await resultOf({ sid: "sess-job-a", uid: "user-a" }, "job-a", {})).status).toBe(200);
    expect((await resultOf({ sid: "sess-retry", uid: "user-a" }, "job-a", {})).status).toBe(200);
  });

  it("delivers once per run: a repeat for a session already delivered is acked and does nothing", async () => {
    state.tables["ScheduledJobRun"] = [{ id: "jr-1", scheduledJobId: "job-a", sessionId: "sess-job-a", status: "completed", completedAt: new Date() }];
    const repeat = await resultOf({ sid: "sess-job-a", uid: "user-a" }, "job-a", { sessionId: "sess-job-a", status: "completed" });
    expect(repeat.status).toBe(200);
    expect(repeat.after).toBeUndefined();
    // A run still waiting for its result is delivered.
    state.tables["ScheduledJobRun"] = [{ id: "jr-1", scheduledJobId: "job-a", sessionId: "sess-job-a", status: "started", completedAt: null }];
    expect((await resultOf({ sid: "sess-job-a", uid: "user-a" }, "job-a", {})).after).toBeTypeOf("function");
  });

  it("stores the result as it came and delivers the revealed copy", async () => {
    Object.assign(state, { finalized: [], messages: [] });
    state.tables["AgentRun"]![0]!["conversationId"] = "chat-of-a";
    state.tables["ScheduledJobRun"] = [];
    Object.assign(jobs()[0]!, { replyMode: "channel", channelId: "chan-a", workspaceId: "ws-1" });
    vi.mocked(getAgentBotAuth).mockResolvedValueOnce({ botUserId: "bot-1" } as never);
    vi.mocked(deliverToJobThread).mockResolvedValueOnce({ conversationId: "thread-1" } as never);
    const run = { sid: "sess-job-a", uid: "user-a" };
    const stored = { sessionId: "sess-job-a", status: "completed", result: "⟦ref:r_out⟧" };
    const asRun = <T>(fn: () => Promise<T>) => runAs({ kind: "run", userId: "user-a", ids: ["user-a"], orgId: ORG1, sessionId: run.sid, agentSlug: "helper" }, fn);
    const out = await asRun(() => handleScheduledJobResult(run, "job-a", stored, { ...stored, result: "Three new tickets today" }));
    await asRun(() => out.after!());
    expect(state.finalized).toEqual([expect.objectContaining({ result: "⟦ref:r_out⟧" })]);
    expect(state.messages).toEqual([expect.objectContaining({ content: "⟦ref:r_out⟧" })]);
    expect(state.tables["ScheduledJobRun"]).toEqual([expect.objectContaining({ result: "⟦ref:r_out⟧" })]);
    expect(vi.mocked(deliverToJobThread).mock.calls.at(-1)![2]).toMatchObject({ markdownText: "Three new tickets today" });
    expect(JSON.stringify([state.finalized, state.messages, state.tables["ScheduledJobRun"]])).not.toContain("Three new tickets");
  });

  it.each(["completed", "cancelled"])("writes and posts nothing for a run recovery replaced (%s)", async (status) => {
    Object.assign(state, { finalized: [], messages: [], replaced: "sess-job-a" });
    state.tables["ScheduledJobRun"] = [];
    vi.mocked(deliverToJobThread).mockClear();
    const payload = { sessionId: "sess-job-a", status, result: "late" };
    const asRun = <T>(fn: () => Promise<T>) => runAs({ kind: "run", userId: "user-a", ids: ["user-a"], orgId: ORG1, sessionId: "sess-job-a", agentSlug: "helper" }, fn);
    const out = await asRun(() => handleScheduledJobResult({ sid: "sess-job-a", uid: "user-a" }, "job-a", payload, payload));
    await asRun(() => out.after!());
    state.replaced = undefined;
    expect([state.finalized, state.messages, state.tables["ScheduledJobRun"]]).toEqual([[], [], []]);
    expect(vi.mocked(deliverToJobThread)).not.toHaveBeenCalled();
  });

  it("refuses a session with no row: nothing ties it to the job", async () => {
    expect((await resultOf({ sid: "sess-unbound", uid: "user-a" }, "job-a", {})).status).toBe(403);
  });

  it("refuses another run of the job's owner, and this job's run under another user", async () => {
    expect((await resultOf({ sid: "sess-chat-a", uid: "user-a" }, "job-a", {})).status).toBe(403);
    expect((await resultOf({ sid: "sess-job-a", uid: "user-b" }, "job-a", {})).status).toBe(403);
  });
});

describe("POST /:id/reschedule", () => {
  const run = (agentSlug = "helper", userId = "user-a"): Principal =>
    ({ kind: "run", userId, ids: [userId], orgId: ORG1, sessionId: "sess-ask", agentSlug, workspaceId: "ws-1" });
  const ask = (body: Record<string, unknown>, p = run()) => {
    const session = p.kind === "run" ? { agentSlug: p.agentSlug } : undefined;
    return call(p, "POST", "/job-a/reschedule", body, {}, session);
  };
  const later = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

  beforeEach(() => {
    Object.assign(jobs()[0]!, { workspaceId: "ws-1", nextRunAt: null });
    state.tables["AgentRun"] = [
      { id: "ar-ask", sessionId: "sess-ask", userId: "user-a", orgId: ORG1, agentSlug: "helper", triggerSource: "spaces", workspaceId: "ws-1", channelId: "chan-ask", conversationId: "chat-ask" },
    ];
  });

  it("posts a card with both times in the run's thread, and changes nothing", async () => {
    const res = await ask({ cronExpression: " 0 10 * * 1-5 " });
    expect(res).toMatchObject({ status: 200, body: { data: { requiresApproval: true, card: "thread" } } });
    const [card] = state.cards;
    expect(card).toMatchObject({ channelId: "chan-ask", conversationId: "chat-ask", workspaceId: "ws-1" });
    expect(card!["flow"].data).toMatchObject({ actionType: "job-reschedule", scheduledJobId: "job-a", creatorUserId: "user-a", from: "0 9 * * *", to: "0 10 * * 1-5" });
    const text = JSON.stringify(card!["flow"].components);
    expect(text).toContain("At 09:00 AM, IST");
    expect(text).toContain("At 10:00 AM, Monday through Friday, IST");
    expect(jobs()[0]).toMatchObject({ status: "active", cronExpression: "0 9 * * *" });
  });

  it.each([{ triggerSource: "chat" }, { workspaceId: "ws-2" }])("asks in a direct message when the run isn't in a Spaces thread of the job's workspace: %o", async (other) => {
    Object.assign(state.tables["AgentRun"]![0]!, other);
    expect((await ask({ cronExpression: "0 10 * * *" })).body["data"]).toMatchObject({ card: "dm" });
    expect(state.cards[0]).toMatchObject({ channelId: "dm-1" });
    expect(state.cards[0]!["conversationId"]).toBeUndefined();
  });

  it("checks the new time as for a new job", async () => {
    for (const body of [{}, { cronExpression: "nope" }, { cronExpression: "*/5 * * * *" }, { cronExpression: "0 9 * * *" }, { runAt: later(1) }]) {
      expect((await ask(body)).status, JSON.stringify(body)).toBe(400);
    }
    Object.assign(jobs()[0]!, { type: "once", cronExpression: null, nextRunAt: new Date("2099-01-01T10:00:10Z") });
    // Its own time is far off, so only what is wrong with the new one can refuse it.
    for (const body of [{ cronExpression: "0 10 * * *" }, { runAt: later(-1) }, { runAt: later(90) }, { runAt: later(3).slice(0, -1) }]) {
      expect((await ask(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(state.cards).toEqual([]);
    expect((await ask({ runAt: later(3) })).status).toBe(200);
  });

  it("reads a one-time job's new time in one form: date, time and offset", async () => {
    Object.assign(jobs()[0]!, { type: "once", cronExpression: null, nextRunAt: new Date("2099-01-01T10:00:10Z") });
    const day = later(3).slice(0, 10);
    for (const runAt of [`${day}T19:30Z`, `${day}T19:30:00Z`, `${day}T19:30:00.123456Z`, `${day}T19:30+05:30`, `${day}T19:30:00-04:00`, `${day}t19:30:00z`]) {
      expect((await ask({ runAt })).status, runAt).toBe(200);
    }
    for (const runAt of ["tomorrow", `${day}T19:30:00`, "t".repeat(50_000), `${day}T${"t".repeat(50_000)}Z`]) {
      expect((await ask({ runAt })).status, runAt.slice(0, 30)).toBe(400);
    }
  });

  it("is for a run of the job's own agent and person, and a job that is active or paused", async () => {
    const body = { cronExpression: "0 10 * * *" };
    for (const p of [run("global-bot"), run("helper", "user-b"), run("helper", "agent"), A, M]) expect([403, 404]).toContain((await ask(body, p)).status);
    expect([403, 404]).toContain((await call(run(), "PATCH", "/job-a", body)).status);
    for (const status of ["pending_approval", "cancelled", "completed"]) {
      jobs()[0]!["status"] = status;
      expect((await ask(body)).status, status).toBe(400);
    }
    expect(state.cards).toEqual([]);
    jobs()[0]!["status"] = "paused";
    expect((await ask(body)).status).toBe(200);
  });

  it("says so when the card can't be posted", async () => {
    state.cardFails = true;
    expect((await ask({ cronExpression: "0 10 * * *" })).status).toBe(502);
  });
});
