import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request } from "express";

/**
 * The agent-views policies (scheduled-job, agent-run, spaces-target, loop-command, agent-list)
 * against an in-memory prisma: each decision, and the rows it opens for the request (its grants). Org 1: A owns agent "helper"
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
// Spaces' /api/channels/claw is an app-login route: only the agent's bot token gets an answer, and
// it lists a channel when the bot (here, every agent's bot is in chan-a) and the member are in it.
vi.mock("xyne-claw-shared/mcp/spaces-api/channels", () => ({
  listChannels: vi.fn(async (params: { ids: string[]; memberUserId: string }, auth?: { agentToken?: string }) => {
    if (!auth?.agentToken) throw new Error("Spaces API 401");
    return { channels: params.ids.filter((id) => (state.members.get(id) ?? []).includes(params.memberUserId)).map((id) => ({ id })), hasMore: false };
  }),
}));
vi.mock("../../surfaces/spaces/user-auth.js", () => ({
  clawAgentIdForSlug: async (slug: string | undefined, orgId: string | undefined) =>
    (state.tables["Agent"] ?? []).find((a) => a["slug"] === slug && a["orgId"] === orgId)?.["id"] ?? null,
  resolveSpacesAccess: async (_userId: string, _ws: unknown, access: { clawAgentId?: string | null }) =>
    access.clawAgentId ? { agentToken: `bot-of-${access.clawAgentId}` } : null,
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
    // The real one filters on the shares relation; the in-memory store matches by the share rows.
    editableWhere: (p: { ids: string[]; orgId: string }) => {
      const shared = (state.tables["AgentShare"] ?? []).filter((s) => p.ids.includes(s["userId"]) && ["EDITOR", "CONTRIBUTOR"].includes(s["role"])).map((s) => s["agentId"]);
      return { orgId: p.orgId, OR: [{ ownerUserId: { in: p.ids } }, { id: { in: shared } }] };
    },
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

const { grantsFor, runAs } = await import("../principal.js");
const { servicePrincipal: servicePrincipalOf, runPrincipal, storedRunPrincipal } = await import("../identity.js");
type Principal = import("../principal.js").Principal;
const { prisma } = await import("../../db.js");
const job = await import("./scheduled-job.js");
const run = await import("./agent-run.js");
const target = await import("./spaces-target.js");
const loop = await import("./loop-command.js");
const list = await import("./agent-list.js");

const ORG1 = "org-1";
const ACTIVE = { status: "ACTIVE" };
const ORG2 = "org-2";
const user = (userId: string, orgId = ORG1): Principal => ({ kind: "user", userId, ids: [userId], orgId });
const A = user("user-a");
const B = user("user-b");
const D = user("user-d");
const M = user("user-m");
const C = user("user-c", ORG2);
const runOf = (userId: string, agentSlug: string, sessionId = "sess-a", workspaceId: string | null = "ws-1"): Principal =>
  ({ kind: "run", userId, ids: [userId], orgId: ORG1, sessionId, agentSlug, ...(workspaceId ? { workspaceId } : {}) });
const as = <T>(p: Principal, fn: () => T) => runAs(p, fn);
const req = (over: Partial<{ cookie: string; spacesUserId: string; workspace: string; agentSlug: string }> = {}) => ({
  body: over.agentSlug ? { agentSlug: over.agentSlug } : {},
  params: {},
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
    OrgMember: [{ id: "m-a", userId: "user-a", orgId: ORG1, leftAt: null }],
    Organization: [{ id: ORG1, status: "ACTIVE" }, { id: ORG2, status: "ACTIVE" }],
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
      { id: "r1", sessionId: "sess-a", userId: "user-a", orgId: ORG1, agentSlug: "helper", channelId: "chan-a", conversationId: "cthreada00000000000000000" },
      { id: "r2", sessionId: "sess-c", userId: "user-c", orgId: ORG2, agentSlug: "helper", channelId: "chan-c", conversationId: "cthreadc00000000000000000" },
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
  });

  it("agentJobs / userJobs open other people's jobs only for an editor or an agent admin", async () => {
    expect(await as(D, async () => (await job.agentJobs(D, "helper")) && grantsFor("ScheduledJob"))).toEqual([{ orgId: ORG1, agentSlug: "helper" }]);
    expect(await as(B, () => job.agentJobs(B, "helper"))).toBe(false);
    expect(await as(M, async () => (await job.userJobs(M, "user-a")) && grantsFor("ScheduledJob"))).toEqual([{ orgId: ORG1, userId: { in: ["user-a"] } }]);
    expect(await as(B, () => job.userJobs(B, "user-a"))).toBe(false);
    expect(await as(M, () => job.userJobs(M, "user-c"))).toBe(false);
  });

  it("agent: a new job's agent must be one the person may call; a run's must be its own", async () => {
    expect(await job.agent(A, "helper")).toBe(true);
    expect(await job.agent(B, "helper")).toBe(false);
    expect(await job.agent(B, "global-bot")).toBe(true);
    expect(await job.agent(runOf("user-a", "helper"), "global-bot")).toBe(false);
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

  it("openSessions: only the named sessions of that agent, in the person's org", async () => {
    expect(await as(B, () => { run.openSessions(B, "helper", ["sess-a", "sess-c"]); return grantsFor("AgentRun"); }))
      .toEqual([{ orgId: ORG1, agentSlug: "helper", sessionId: { in: ["sess-a", "sess-c"] } }]);
    expect(await as(B, () => grantsFor("AgentRun"))).toEqual([]);
  });

  it("runPrincipal: an agent-owned run's token must name its agent by both app and slug", async () => {
    Object.assign(state.tables["Agent"]![0]!, { spacesAppId: "app-helper", org: ACTIVE });
    const token = (aslug: string | undefined) => ({ v: 1, sid: "s", uid: "agent", ...(aslug ? { aslug } : {}), appid: "app-helper", iat: 0, exp: 0 });
    expect(await runPrincipal(token("helper"))).toMatchObject({ ids: ["agent"], orgId: ORG1, agentSlug: "helper" });
    expect(await runPrincipal(token("global-bot"))).toMatchObject({ orgId: undefined });
    expect(await runPrincipal(token(undefined))).toMatchObject({ orgId: undefined });
  });

  it("storedRunPrincipal: a run by its row; an agent's own run in its row's org; ids that aren't the row's get none", async () => {
    state.tables["AgentRun"]!.push({ id: "r3", sessionId: "sess-g", userId: "agent", orgId: ORG2, agentSlug: "helper", channelId: null, conversationId: "automation-1" });
    expect(await storedRunPrincipal("sess-g")).toEqual({ kind: "run", userId: "agent", ids: ["agent"], orgId: ORG2, sessionId: "sess-g", agentSlug: "helper" });
    expect(await storedRunPrincipal("sess-g", { userId: "agent", agentSlug: "global-bot" })).toBeUndefined();
    expect(await storedRunPrincipal("sess-a")).toMatchObject({ kind: "run", userId: "user-a", orgId: ORG1, sessionId: "sess-a", agentSlug: "helper" });
    expect(await storedRunPrincipal("sess-a", { userId: "user-b" })).toBeUndefined();
    expect(await storedRunPrincipal("sess-none")).toBeUndefined();
  });

  it("orgView / agentView: a person's run has its person's views; an agent-owned run has none", async () => {
    const adminRun = runOf("user-m", "global-bot", "sess-m");
    expect(await as(adminRun, async () => (await run.orgView(adminRun)) && grantsFor("AgentRun"))).toEqual([{ orgId: ORG1 }]);
    const editorRun = runOf("user-d", "global-bot", "sess-d");
    expect(await as(editorRun, () => run.agentView(editorRun, "helper"))).toBe(true);
    expect(await as(runOf("user-b", "global-bot"), () => run.orgView(runOf("user-b", "global-bot")))).toBe(false);
    const agentRun = runOf("agent", "helper", "sess-h");
    expect(await as(agentRun, () => run.orgView(agentRun))).toBe(false);
    expect(await as(agentRun, () => run.agentView(agentRun, "helper"))).toBe(false);
  });

  it("agentView: the agent's owner, editor or an agent admin", async () => {
    for (const p of [A, D, M]) expect(await as(p, () => run.agentView(p, "helper"))).toBe(true);
    expect(await as(B, () => run.agentView(B, "helper"))).toBe(false);
    // C's "helper" is org 2's own agent: C's view opens org 2's runs, never org 1's.
    expect(await as(C, () => run.agentView(C, "global-bot"))).toBe(false);
  });
});

describe("spaces-target policy", () => {
  it("channel: a person must be a member, as Spaces answers to the delivering agent's bot; no agent, no channel", async () => {
    expect(await as(A, () => target.channel(A, "chan-a", req({ spacesUserId: "spaces-a", agentSlug: "helper" })))).toBe(true);
    expect(await as(B, () => target.channel(B, "chan-a", req({ spacesUserId: "spaces-b", agentSlug: "helper" })))).toBe(false);
    // No agent named: no bot to ask, so no channel (a cookie alone gets Spaces' 401).
    expect(await as(A, () => target.channel(A, "chan-a", req({ cookie: "s=1", spacesUserId: "spaces-a" })))).toBe(false);
    // Another org's person, with their own Spaces id and their org's agent of that slug: not in it.
    expect(await as(C, () => target.channel(C, "chan-a", req({ spacesUserId: "spaces-c", agentSlug: "helper" })))).toBe(false);
  });

  it("channel: an existing job's or run's own agent delivers, whatever agent the body names", async () => {
    const at = (params: Record<string, string>, agentSlug: string) =>
      ({ ...req({ spacesUserId: "spaces-a", agentSlug }), params }) as unknown as Request;
    expect(await as(A, () => target.channel(A, "chan-a", at({ id: "job-a" }, "no-such-agent")))).toBe(true);
    expect(await as(A, () => target.channel(A, "chan-a", at({ sessionId: "sess-a" }, "no-such-agent")))).toBe(true);
    // A new job (no job or run yet): the body's agent.
    expect(await as(A, () => target.channel(A, "chan-a", at({}, "no-such-agent")))).toBe(false);
  });

  it("channel / conversation: a run delivers only to its own run's channel and thread", async () => {
    const r = runOf("user-a", "helper");
    expect(await as(r, () => target.channel(r, "chan-a", req()))).toBe(true);
    expect(await as(r, () => target.channel(r, "chan-c", req()))).toBe(false);
    expect(await as(r, () => target.conversation(r, "cthreada00000000000000000"))).toBe(true);
    const other = runOf("user-b", "helper");
    expect(await as(other, () => target.channel(other, "chan-a", req()))).toBe(false);
    // Its own channel needs no workspace (it is already there); another one does.
    const unplaced = runOf("user-a", "helper", "sess-a", null);
    expect(await as(unplaced, () => target.channel(unplaced, "chan-a", req()))).toBe(true);
    expect(await as(unplaced, () => target.channel(unplaced, "chan-c", req()))).toBe(false);
  });

  it("channel: a chat run asks Spaces about the channel it was opened in, as for any other", async () => {
    state.tables["AgentRun"]!.push(
      { id: "r3", sessionId: "sess-chat", userId: "user-a", orgId: ORG1, agentSlug: "helper", channelId: "chan-x", triggerSource: "chat" },
      { id: "r4", sessionId: "sess-chat-in", userId: "user-a", orgId: ORG1, agentSlug: "helper", channelId: "chan-a", triggerSource: "chat" },
    );
    const out = runOf("user-a", "helper", "sess-chat");
    expect(await as(out, () => target.channel(out, "chan-x", req({ agentSlug: "helper" })))).toBe(false);
    const inIt = runOf("user-a", "helper", "sess-chat-in");
    expect(await as(inIt, () => target.channel(inIt, "chan-a", req({ agentSlug: "helper" })))).toBe(true);
  });

  it("workspace, for a run: only the one recorded when it started, never its person's current one", async () => {
    // user-a has an active identity in ws-1, and the request names ws-2: neither counts for a run.
    const inWs2 = runOf("user-a", "helper", "sess-a", "ws-2");
    expect(await as(inWs2, () => target.workspace(inWs2, "ws-2", req()))).toBe(true);
    expect(await as(inWs2, () => target.workspace(inWs2, "ws-1", req({ workspace: "ws-1" })))).toBe(false);
    const unplaced = runOf("user-a", "helper", "sess-a", null);
    expect(await as(unplaced, () => target.workspace(unplaced, "ws-1", req({ workspace: "ws-1" })))).toBe(false);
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
    expect(await runAs(B, () => loop.read(B, "loop-pub"))).toBe(true);
    expect(await runAs(B, () => loop.read(B, "loop-draft"))).toBe(false);
    expect(await runAs(A, () => loop.read(A, "loop-draft"))).toBe(true);
    expect(await runAs(M, () => loop.read(M, "loop-draft"))).toBe(true);
    expect(await runAs(C, () => loop.read(C, "loop-pub"))).toBe(false);
    expect(await runAs(B, () => loop.edit(B, "loop-pub"))).toBe(false);
    expect(await runAs(A, () => loop.edit(A, "loop-pub"))).toBe(true);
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
    expect(await runAs(A, () => list.seeById(A, "ag-1"))).toBe(true);
    expect(await runAs(B, () => list.seeById(B, "ag-1"))).toBe(false);
    expect(await runAs(C, () => list.seeById(C, "ag-1"))).toBe(false);
    expect(await runAs(B, () => list.seeById(B, "ag-2"))).toBe(true);
  });
});
