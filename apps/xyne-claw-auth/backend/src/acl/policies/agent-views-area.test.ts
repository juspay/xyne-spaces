import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request } from "express";

/**
 * The agent-views policies (scheduled-job, agent-run, spaces-target, loop-command, agent-list)
 * against an in-memory prisma running the real ACL backstop. Org 1: A owns agent "helper"
 * (private) and a job on it; D has an EDITOR share on it; B is another member; M is an agent
 * admin. C is in org 2.
 */

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, any>>>,
  agentAdmins: new Set<string>(),
  members: new Map<string, string[]>(),
}));

vi.mock("../../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../../middleware/agent-acl.js", () => ({
  isAgentAdmin: vi.fn(async (userId: string, orgId: string) => state.agentAdmins.has(`${orgId}|${userId}`)),
  isOrgAdmin: vi.fn(async () => false),
}));
vi.mock("../../lib/users-jit.js", () => ({
  findUserByAnyId: vi.fn(async (id: string) => (state.tables["User"] ?? []).find((u) => u["id"] === id) ?? null),
  userIdAliasesFor: vi.fn(async (id: string) => [id]),
}));
// Spaces thread membership: a thread's owner is a member; anyone else is "unknown" (Spaces not
// asked or not sure), which is not a yes (acl/policies/conversation.ts).
vi.mock("../../lib/conversation-access.js", () => ({
  baseConversationId: (id: string) => id.split("__branch__")[0] ?? id,
  checkConversationAccess: vi.fn(async (id: string, userId: string) =>
    (state.tables["Conversation"] ?? []).some((c) => c["id"] === id && c["ownerUserId"] === userId) ? "ok" : "unknown"),
}));
vi.mock("xyne-claw-shared/mcp/spaces-api/channels", () => ({
  listChannels: vi.fn(async (params: { ids: string[]; memberUserId: string }) => ({
    channels: params.ids.filter((id) => (state.members.get(id) ?? []).includes(params.memberUserId)).map((id) => ({ id })),
    hasMore: false,
  })),
}));
// Agent visibility is acl/policies/agent.ts's (its relation filters are beyond the testkit).
vi.mock("./agent.js", () => {
  const find = (p: { orgId?: string }, slug: string) => (state.tables["Agent"] ?? []).find((a) => a["orgId"] === p.orgId && a["slug"] === slug);
  const admin = (p: { userId: string; orgId?: string }) => state.agentAdmins.has(`${p.orgId}|${p.userId}`);
  const editors = (a: Record<string, any>) => (state.tables["AgentShare"] ?? []).filter((s) => s["agentId"] === a["id"]).map((s) => s["userId"]);
  return {
    see: async (p: { userId: string; ids: string[]; orgId?: string }, slug: string) => {
      const a = find(p, slug);
      return !!a && (a["scope"] === "global" || p.ids.includes(a["ownerUserId"]) || editors(a).some((e) => p.ids.includes(e)) || admin(p));
    },
    invoke: async (p: { userId: string; ids: string[]; orgId?: string }, slug: string) => {
      const a = find(p, slug);
      return !!a && (a["scope"] === "global" || p.ids.includes(a["ownerUserId"]) || editors(a).some((e) => p.ids.includes(e)));
    },
    edit: async (p: { userId: string; ids: string[]; orgId?: string }, slug: string) => {
      const a = find(p, slug);
      return !!a && (p.ids.includes(a["ownerUserId"]) || editors(a).some((e) => p.ids.includes(e)) || admin(p));
    },
    ownRun: (p: { kind: string; agentSlug?: string }, slug: string) => p.kind === "run" && p.agentSlug === slug,
  };
});
vi.mock("../../db.js", async () => {
  const { memoryDb } = await import("../memory-db.testkit.js");
  const db = memoryDb(new Proxy({}, {
    get: (_t, model: string) => state.tables[model],
    set: (_t, model: string, rows) => { state.tables[model] = rows; return true; },
  }) as never);
  return { prisma: db.client };
});

const { runAs } = await import("../principal.js");
const { servicePrincipal: servicePrincipalOf, runPrincipal } = await import("../identity.js");
type Principal = import("../principal.js").Principal;
const { prisma } = await import("../../db.js");
const job = await import("./scheduled-job.js");
const run = await import("./agent-run.js");
const target = await import("./spaces-target.js");
const { rawScope } = await import("../raw-scope.js");
const loop = await import("./loop-command.js");
const list = await import("./agent-list.js");

const ORG1 = "org-1";
const ORG2 = "org-2";
const user = (userId: string, orgId = ORG1): Principal => ({ kind: "user", userId, ids: [userId], orgId });
const A = user("user-a");
const B = user("user-b");
const D = user("user-d");
const M = user("user-m");
const C = user("user-c", ORG2);
const runOf = (userId: string, agentSlug: string, sessionId = "sess-a"): Principal =>
  ({ kind: "run", userId, ids: [userId], orgId: ORG1, sessionId, agentSlug });
const as = <T>(p: Principal, fn: () => T) => runAs(p, fn);
const req = (over: Partial<{ cookie: string; spacesUserId: string; workspace: string }> = {}) => ({
  headers: {
    ...(over.cookie ? { cookie: over.cookie } : {}),
    ...(over.spacesUserId ? { "x-spaces-user-id": over.spacesUserId } : {}),
    ...(over.workspace ? { "x-spaces-workspace-id": over.workspace } : {}),
  },
}) as unknown as Request;

beforeEach(() => {
  state.agentAdmins = new Set([`${ORG1}|user-m`]);
  state.members = new Map([["chan-a", ["spaces-a"]]]);
  state.tables = {
    User: [{ id: "user-a", orgId: ORG1 }, { id: "user-b", orgId: ORG1 }, { id: "user-c", orgId: ORG2 }],
    Agent: [
      { id: "ag-1", slug: "helper", orgId: ORG1, scope: "personal", ownerUserId: "user-a" },
      { id: "ag-2", slug: "global-bot", orgId: ORG1, scope: "global", ownerUserId: "user-m" },
      { id: "ag-3", slug: "helper", orgId: ORG2, scope: "personal", ownerUserId: "user-c" },
    ],
    AgentShare: [{ id: "sh-1", agentId: "ag-1", userId: "user-d", role: "EDITOR" }],
    ScheduledJob: [
      { id: "job-a", userId: "user-a", orgId: ORG1, agentSlug: "helper", task: "daily digest" },
      { id: "job-c", userId: "user-c", orgId: ORG2, agentSlug: "helper", task: "other org" },
    ],
    AgentRun: [
      { id: "r1", sessionId: "sess-a", userId: "user-a", orgId: ORG1, agentSlug: "helper", channelId: "chan-a", conversationId: "thread-a" },
      { id: "r2", sessionId: "sess-c", userId: "user-c", orgId: ORG2, agentSlug: "helper", channelId: "chan-c", conversationId: "thread-c" },
    ],
    UserSurfaceIdentity: [
      { id: "usi-a", surfaceId: "spaces", surfaceWorkspaceId: "ws-1", surfaceUserId: "spaces-a", userId: "user-a", orgId: ORG1, status: "ACTIVE" },
    ],
    LoopCommandDefinition: [
      { id: "loop-draft", orgId: ORG1, createdByUserId: "user-a", published: false },
      { id: "loop-pub", orgId: ORG1, createdByUserId: "user-a", published: true },
    ],
  };
});

describe("scheduled-job policy", () => {
  it("own: only the owner's job; a run only its own agent's", async () => {
    expect(await as(A, () => job.own(A, "job-a"))).toBe(true);
    for (const p of [B, D, M, C]) expect(await as(p, () => job.own(p, "job-a"))).toBe(false);
    expect(await as(runOf("user-a", "helper"), () => job.own(runOf("user-a", "helper"), "job-a"))).toBe(true);
    expect(await as(runOf("user-a", "other"), () => job.own(runOf("user-a", "other"), "job-a"))).toBe(false);
  });

  it("control: the owner or an agent admin of the job's org, and the job then reads for them", async () => {
    expect(await as(M, async () => (await job.control(M, "job-a")) && !!(await prisma.scheduledJob.findUnique({ where: { id: "job-a" } })))).toBe(true);
    for (const p of [B, D, C]) expect(await as(p, () => job.control(p, "job-a"))).toBe(false);
    // Org 1's admin opens no other org's job.
    expect(await as(M, () => job.control(M, "job-c"))).toBe(false);
  });

  it("view: an editor of the job's agent reads it; another member and another org don't", async () => {
    expect(await as(D, async () => (await job.view(D, "job-a")) && !!(await prisma.scheduledJob.findUnique({ where: { id: "job-a" } })))).toBe(true);
    expect(await as(B, () => job.view(B, "job-a"))).toBe(false);
    expect(await as(C, () => job.view(C, "job-a"))).toBe(false);
    // Without the policy's grant the backstop shows B nothing.
    expect(await as(B, () => prisma.scheduledJob.findMany({}))).toEqual([]);
  });

  it("agentJobs / userJobs open other people's jobs only for an editor or an agent admin", async () => {
    expect(await as(D, async () => (await job.agentJobs(D, "helper")) && (await prisma.scheduledJob.findMany({})).length)).toBe(1);
    expect(await as(B, () => job.agentJobs(B, "helper"))).toBe(false);
    expect(await as(M, async () => (await job.userJobs(M, "user-a")) && (await prisma.scheduledJob.findMany({})).map((j) => j["id"]))).toEqual(["job-a"]);
    expect(await as(B, () => job.userJobs(B, "user-a"))).toBe(false);
    expect(await as(M, () => job.userJobs(M, "user-c"))).toBe(false);
  });

  it("agent: a new job's agent must be one the person may call; a run's must be its own", async () => {
    expect(await job.agent(A, "helper")).toBe(true);
    expect(await job.agent(B, "helper")).toBe(false);
    expect(await job.agent(B, "global-bot")).toBe(true);
    expect(await job.agent(runOf("user-a", "helper"), "global-bot")).toBe(false);
  });

  it("the scheduler service reads a job only to learn its owner; it may not change one", async () => {
    await as(servicePrincipalOf("scheduler"), async () => {
      expect((await prisma.scheduledJob.findUnique({ where: { id: "job-a" } }))?.["userId"]).toBe("user-a");
      await expect(prisma.scheduledJob.update({ where: { id: "job-a" }, data: { status: "paused" } })).rejects.toThrow(/scheduler service/);
    });
    await expect(as(servicePrincipalOf("xyne-claw"), () => prisma.scheduledJob.findMany({}))).rejects.toThrow(/xyne-claw service/);
  });
});

describe("agent-run policy", () => {
  it("own: the person's own run in their org", async () => {
    expect(await as(A, () => run.own(A, "sess-a"))).toBe(true);
    for (const p of [B, M, C]) expect(await as(p, () => run.own(p, "sess-a"))).toBe(false);
  });

  it("orgRun / orgView: an agent admin, for their own org's runs only", async () => {
    expect(await as(M, () => run.orgRun(M, "sess-a"))).toBe(true);
    expect(await as(M, () => run.orgRun(M, "sess-c"))).toBe(false);
    expect(await as(B, () => run.orgRun(B, "sess-a"))).toBe(false);
    expect(await as(M, () => run.orgView(M))).toBe(true);
    expect(await as(A, () => run.orgView(A))).toBe(false);
  });

  it("threadRuns: a writer of the thread sees the agent's running runs in it, whoever started them", async () => {
    state.tables["Conversation"] = [{ id: "thread-a", ownerUserId: "user-a", orgId: ORG1, kind: "thread" }];
    state.tables["AgentRun"]!.push(
      { id: "r3", sessionId: "sess-b", userId: "user-b", orgId: ORG1, agentSlug: "helper", conversationId: "thread-a", status: "running" },
      { id: "r4", sessionId: "sess-b2", userId: "user-b", orgId: ORG1, agentSlug: "helper", conversationId: "thread-a", status: "completed" },
    );
    const running = () => prisma.agentRun.findMany({ where: { conversationId: "thread-a" } });
    const ids = (rows: Array<Record<string, unknown>>) => rows.map((r) => r["sessionId"]).sort();
    expect(ids(await as(A, async () => (await run.threadRuns(A, "thread-a", "helper")) ? running() : [])))
      .toEqual(["sess-a", "sess-b"]);
    // Not a writer of the thread (an agent admin is not one by that alone): nothing opens; nor for C, another org.
    expect(await as(M, () => run.threadRuns(M, "thread-a", "helper"))).toBe(false);
    expect(ids(await as(M, running))).toEqual([]);
    expect(await as(C, () => run.threadRuns(C, "thread-a", "helper"))).toBe(false);
  });

  it("openSessions: only the named sessions of that agent, in the person's org", async () => {
    const all = () => prisma.agentRun.findMany({});
    expect((await as(B, async () => { run.openSessions(B, "helper", ["sess-a", "sess-c"]); return all(); })).map((r) => r["sessionId"]))
      .toEqual(["sess-a"]);
    expect(await as(B, all)).toEqual([]);
  });

  it("rawScope: the person's runs, plus the grants this request holds, as SQL", async () => {
    const sql = (p: Principal, grant?: () => Promise<unknown>) => as(p, async () => { await grant?.(); const s = rawScope("AgentRun"); return { text: s.sql, values: s.values }; });
    const own = await sql(B);
    expect(own.text).toBe('("userId" = ANY(?::text[]) AND "orgId" = ?)');
    expect(own.values).toEqual([["user-b"], ORG1]);
    const admin = await sql(M, () => run.orgView(M));
    expect(admin.text).toContain(" OR ");
    expect(admin.values).toEqual([["user-m"], ORG1, ORG1]);
    expect(await as(servicePrincipalOf("scheduler"), () => rawScope("AgentRun").sql)).toBe("TRUE");
    expect(() => as(servicePrincipalOf("xyne-claw-mcp"), () => rawScope("AgentRun"))).toThrow(/xyne-claw-mcp service/);
    expect(() => rawScope("AgentRun")).toThrow(/no principal/);
  });

  it("an agent-owned run has only its own agent's runs (all agents' share the owner \"agent\")", async () => {
    state.tables["AgentRun"]!.push(
      { id: "r5", sessionId: "sess-h", userId: "agent", orgId: ORG1, agentSlug: "helper", task: "helper's automation", status: "completed" },
      { id: "r6", sessionId: "sess-g", userId: "agent", orgId: ORG1, agentSlug: "global-bot", task: "global-bot's automation", status: "completed" },
    );
    const helperRun = runOf("agent", "helper", "sess-h");
    expect((await as(helperRun, () => prisma.agentRun.findMany({}))).map((r) => r["sessionId"])).toEqual(["sess-h"]);
    expect(await as(helperRun, () => run.own(helperRun, "sess-h"))).toBe(true);
    expect(await as(helperRun, () => run.own(helperRun, "sess-g"))).toBe(false);
    await expect(as(helperRun, () => prisma.agentRun.create({ data: { sessionId: "x", userId: "agent", orgId: ORG1, agentSlug: "global-bot" } as never })))
      .rejects.toThrow(/acting agent/);
    const sql = as(helperRun, () => rawScope("AgentRun"));
    expect(sql.sql).toBe('("userId" = ANY(?::text[]) AND "orgId" = ? AND "agentSlug" = ?)');
    expect(sql.values).toEqual([["agent"], ORG1, "helper"]);
    // Its jobs too.
    state.tables["ScheduledJob"]!.push({ id: "job-g", userId: "agent", orgId: ORG1, agentSlug: "global-bot", task: "t" });
    expect(await as(helperRun, () => prisma.scheduledJob.findMany({}))).toEqual([]);
  });

  it("runPrincipal: an agent-owned run's token must name its agent by both app and slug", async () => {
    state.tables["Agent"]![0]!["spacesAppId"] = "app-helper";
    const token = (aslug: string | undefined) => ({ v: 1, sid: "s", uid: "agent", ...(aslug ? { aslug } : {}), appid: "app-helper", iat: 0, exp: 0 });
    expect(await runPrincipal(token("helper"))).toMatchObject({ ids: ["agent"], orgId: ORG1, agentSlug: "helper" });
    expect(await runPrincipal(token("global-bot"))).toMatchObject({ orgId: undefined });
    expect(await runPrincipal(token(undefined))).toMatchObject({ orgId: undefined });
  });

  it("orgView / agentView: a person's run has its person's views; an agent-owned run has none", async () => {
    const adminRun = runOf("user-m", "global-bot", "sess-m");
    expect(await as(adminRun, async () => (await run.orgView(adminRun)) && (await prisma.agentRun.findMany({})).map((r) => r["sessionId"]))).toEqual(["sess-a"]);
    const editorRun = runOf("user-d", "global-bot", "sess-d");
    expect(await as(editorRun, () => run.agentView(editorRun, "helper"))).toBe(true);
    expect(await as(runOf("user-b", "global-bot"), () => run.orgView(runOf("user-b", "global-bot")))).toBe(false);
    const agentRun = runOf("agent", "helper", "sess-h");
    expect(await as(agentRun, () => run.orgView(agentRun))).toBe(false);
    expect(await as(agentRun, () => run.agentView(agentRun, "helper"))).toBe(false);
  });

  it("openChildren: the runs a visible run delegated to, other agents' too, and no others", async () => {
    state.tables["AgentRun"]!.push(
      { id: "r7", sessionId: "sess-child", userId: "user-b", orgId: ORG1, agentSlug: "global-bot", parentSessionId: "sess-a" },
      { id: "r8", sessionId: "sess-other", userId: "user-b", orgId: ORG1, agentSlug: "global-bot", parentSessionId: "sess-x" },
    );
    const children = () => prisma.agentRun.findMany({ where: { parentSessionId: { in: ["sess-a", "sess-x"] } } });
    expect(await as(D, children)).toEqual([]);
    expect((await as(D, async () => { run.openChildren(D, "sess-a"); return children(); })).map((r) => r["sessionId"])).toEqual(["sess-child"]);
    expect(await as(C, async () => { run.openChildren(C, "sess-a"); return children(); })).toEqual([]);
  });

  it("agentView: the agent's owner, editor or an agent admin", async () => {
    for (const p of [A, D, M]) expect(await as(p, () => run.agentView(p, "helper"))).toBe(true);
    expect(await as(B, () => run.agentView(B, "helper"))).toBe(false);
    // C's "helper" is org 2's own agent: C's view opens org 2's runs, never org 1's.
    expect(await as(C, () => run.agentView(C, "global-bot"))).toBe(false);
  });
});

describe("spaces-target policy", () => {
  it("channel: a person must be a member, as Spaces answers on their own session; no session, no channel", async () => {
    expect(await target.channel(A, "chan-a", req({ cookie: "s=1", spacesUserId: "spaces-a" }))).toBe(true);
    expect(await target.channel(B, "chan-a", req({ cookie: "s=1", spacesUserId: "spaces-b" }))).toBe(false);
    expect(await target.channel(A, "chan-a", req({ spacesUserId: "spaces-a" }))).toBe(false);
  });

  it("channel / conversation: a run delivers only to its own run's channel and thread", async () => {
    const r = runOf("user-a", "helper");
    expect(await as(r, () => target.channel(r, "chan-a", req()))).toBe(true);
    expect(await as(r, () => target.channel(r, "chan-c", req()))).toBe(false);
    expect(await as(r, () => target.conversation(r, "thread-a"))).toBe(true);
    const other = runOf("user-b", "helper");
    expect(await as(other, () => target.channel(other, "chan-a", req()))).toBe(false);
  });

  it("workspace: the one Spaces verified for the request, or one the person has an active identity in", async () => {
    expect(await target.workspace(A, "ws-1", req())).toBe(true);
    expect(await target.workspace(B, "ws-1", req())).toBe(false);
    expect(await target.workspace(B, "ws-2", req({ workspace: "ws-2" }))).toBe(true);
    expect(await target.workspace(C, "ws-1", req())).toBe(false);
  });
});

describe("loop-command policy", () => {
  it("read: published, the creator's own, or an agent admin; edit: the creator or an agent admin", async () => {
    expect(await loop.read(B, "loop-pub")).toBe(true);
    expect(await loop.read(B, "loop-draft")).toBe(false);
    expect(await loop.read(A, "loop-draft")).toBe(true);
    expect(await loop.read(M, "loop-draft")).toBe(true);
    expect(await loop.read(C, "loop-pub")).toBe(false);
    expect(await loop.edit(B, "loop-pub")).toBe(false);
    expect(await loop.edit(A, "loop-pub")).toBe(true);
  });
});

describe("agent-list policy", () => {
  it("visibleWhere: global, owned or shared in the org; every org agent for an agent admin; nothing without an org", async () => {
    expect(await list.visibleWhere(B)).toEqual({
      orgId: ORG1,
      OR: [{ scope: "global" }, { ownerUserId: { in: ["user-b"] } }, { shares: { some: { userId: { in: ["user-b"] } } } }],
    });
    expect(await list.visibleWhere(M)).toEqual({ orgId: ORG1 });
    // A run also sees its own agent: an agent-owned run, the org's global agents and itself.
    expect(await list.visibleWhere(runOf("agent", "helper"))).toEqual({
      orgId: ORG1,
      OR: [{ scope: "global" }, { ownerUserId: { in: ["agent"] } }, { shares: { some: { userId: { in: ["agent"] } } } }, { slug: "helper" }],
    });
    expect(await list.visibleWhere({ kind: "user", userId: "user-b", ids: ["user-b"], orgId: undefined })).toBeNull();
    expect(await list.visibleWhere(servicePrincipalOf("xyne-spaces"))).toBeNull();
  });

  it("seeById: an agent of the person's org they may see", async () => {
    expect(await list.seeById(A, "ag-1")).toBe(true);
    expect(await list.seeById(B, "ag-1")).toBe(false);
    expect(await list.seeById(C, "ag-1")).toBe(false);
    expect(await list.seeById(B, "ag-2")).toBe(true);
  });
});
