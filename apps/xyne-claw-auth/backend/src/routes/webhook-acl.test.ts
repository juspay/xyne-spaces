import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentRunConversationId } from "../lib/agent-owned-run.js";
import { runAs, type Principal } from "../acl/principal.js";

/**
 * Who routes/webhook.ts acts as (routes/webhook-acl.ts). A run token settles only its own run:
 * when its session was never registered, the context is built from that session's own AgentRun
 * row. Spaces events act as the person they name.
 */

const state = vi.hoisted(() => ({
  recovery: new Map<string, unknown>(),
  sessions: new Map<string, unknown>(),
  runs: new Map<string, Record<string, unknown>>(),
  conversations: new Map<string, { ownerUserId: string; orgId: string; kind?: string }>(),
  users: new Map<string, string>(),
  setSession: [] as string[],
  spacesOk: new Set<string>(),
}));

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

vi.mock("../lib/session-context.js", () => ({
  getSession: vi.fn(async (sid: string) => state.sessions.get(sid) ?? null),
  setSession: vi.fn(async (sid: string) => { state.setSession.push(sid); }),
}));
vi.mock("../queue/run-recovery-worker.js", () => ({ getRecoveryContextForSession: vi.fn(async (sid: string) => state.recovery.get(sid) ?? null) }));
vi.mock("../lib/conversation-access.js", () => ({
  baseConversationId: (id: string) => id.split("__branch__")[0] || undefined,
  checkConversationAccess: vi.fn(async (conv: string, userId: string) => (state.spacesOk.has(`${conv}|${userId}`) ? "ok" : "denied")),
}));
vi.mock("../lib/users-jit.js", () => ({
  userIdAliasesFor: vi.fn(async (id: string) => [id]),
  resolveClawUserIdForSpacesIdentity: vi.fn(async (spacesId: string) => (spacesId.startsWith("spaces-") ? spacesId.slice(7) : undefined)),
  ensureUserExists: vi.fn(async () => undefined),
}));

// The policy's lookup: the row of that id, whoever holds it; a row read back with its id's kind.
function held(where: { id: string }) {
  const row = state.conversations.get(where.id);
  return row ? { kind: where.id.startsWith("chat-") ? "direct" : "thread", ...row } : null;
}
vi.mock("../db.js", () => ({
  prisma: {
    conversation: {
      createMany: vi.fn(async ({ data }: { data: Array<{ id: string; ownerUserId: string; orgId: string }> }) => {
        for (const row of data) if (!state.conversations.has(row.id)) state.conversations.set(row.id, row);
        return { count: 1 };
      }),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => held(where)),
    },
    user: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (state.users.has(where.id) ? { orgId: state.users.get(where.id) } : null)) },
    scheduledJob: { findUnique: vi.fn(async () => ({ conversationId: "thread" })) },
    agentRun: { findUnique: vi.fn(async ({ where }: { where: { sessionId: string } }) => state.runs.get(where.sessionId) ?? null) },
    agent: { findUnique: vi.fn(async () => ({ id: "ag-1", spacesAppId: "app-1", spacesAppUserId: "bot-1" })) },
  },
}));

const { resolveResultContext, senderWritesConversation } = await import("./webhook-acl.js");

const runOf = (userId: string, orgId: string, sessionId = "sess-new"): Principal => ({ kind: "run", userId, ids: [userId], orgId, sessionId, agentSlug: "helper" });
const ctxFor = (owner: string, conversationId: string) => ({ conversationId, agentSlug: "helper", senderId: owner, mentionedUserId: "", responseMode: "conversation" });

beforeEach(() => {
  state.sessions.clear();
  state.recovery.clear();
  state.runs = new Map([["sess-new", { userId: "alice", orgId: "org-a", agentSlug: "helper", conversationId: "chat-a", channelId: "chan-a", workspaceId: null, task: "t" }]]);
  state.conversations.clear();
  state.setSession = [];
  state.spacesOk = new Set();
  state.users = new Map([["alice", "org-a"], ["bob", "org-a"], ["carol", "org-c"]]);
  state.conversations.set("chat-a", { ownerUserId: "alice", orgId: "org-a" });
  state.conversations.set("chat-b", { ownerUserId: "bob", orgId: "org-a" });
});

describe("/webhook/result for a session that was never registered", () => {
  it("builds the context from the token run's own row and remembers it under the session", async () => {
    const ctx = await runAs(runOf("alice", "org-a"), () => resolveResultContext("sess-new"));
    expect(ctx).toMatchObject({ conversationId: "chat-a", agentSlug: "helper", senderId: "alice", targetUserId: "alice", channelId: "chan-a", agentId: "ag-1" });
    expect(state.setSession).toEqual(["sess-new"]);
  });

  it("refuses a session with no row, and a row that isn't the token run's", async () => {
    expect(await runAs(runOf("alice", "org-a", "sess-none"), () => resolveResultContext("sess-none"))).toBeNull();
    expect(await runAs(runOf("bob", "org-a"), () => resolveResultContext("sess-new"))).toBeNull();
    expect(await runAs(runOf("carol", "org-c"), () => resolveResultContext("sess-new"))).toBeNull();
    expect(await runAs(runOf("alice", "org-a", "sess-other"), () => resolveResultContext("sess-new"))).toBeNull();
    expect(state.setSession).toEqual([]);
  });

  it("uses the registered session as is", async () => {
    state.sessions.set("sess-known", ctxFor("alice", "chat-b"));
    const ctx = await runAs(runOf("alice", "org-a", "sess-known"), () => resolveResultContext("sess-known"));
    expect(ctx).toMatchObject({ conversationId: "chat-b" });
  });
});

describe("/webhook/result session bindings", () => {
  const resolve = (p = runOf("alice", "org-a")) => runAs(p, () => resolveResultContext("sess-new"));
  const ctx = ctxFor("alice", "chat-a");

  it("checks the run principal even before the row is written", async () => {
    state.runs.clear();
    state.sessions.set("sess-new", { ...ctx, agentOrgId: "org-a" });
    expect(await resolve()).toMatchObject(ctx);
    expect(await resolve(runOf("bob", "org-a"))).toBeNull();
    expect(await resolve(runOf("alice", "org-c"))).toBeNull();
    expect(await resolve(runOf("alice", "org-a", "other"))).toBeNull();
    expect(await resolveResultContext("sess-new")).toBeNull();
  });

  it("checks the session and recovery context against the run", async () => {
    state.recovery.set("sess-new", ctx);
    expect(await resolve()).toEqual(ctx);
    for (const change of [{ senderId: "bob" }, { targetUserId: "bob" }, { agentSlug: "other" }, { agentId: "other" },
      { agentOrgId: "org-c" }, { conversationId: "chat-b" }, { conversationId: "chat-b", resultForwardUrl: "https://example.org" }]) {
      state.sessions.set("sess-new", { ...ctx, ...change });
      expect(await resolve()).toBeNull();
    }
    state.sessions.clear();
    state.recovery.set("sess-new", { ...ctx, conversationId: "chat-b" });
    expect(await resolve()).toBeNull();
    expect(state.setSession).toEqual([]);
  });

  it("matches the row's person, org and agent for registered runs and continuations", async () => {
    const row = state.runs.get("sess-new");
    for (const change of [{ userId: "bob" }, { orgId: "org-c" }, { agentSlug: "other" }]) {
      state.runs.set("sess-new", { ...row, ...change });
      state.sessions.set("sess-new", ctx);
      expect(await resolve()).toBeNull();
      state.sessions.clear();
      expect(await resolve()).toBeNull();
    }
  });

  it("uses the twin owner's verified ids for approval and recovery", async () => {
    const twin = { ...ctx, senderId: "bob", responseMode: "approval", mentionedUserId: "alias" };
    const p = { ...runOf("alice", "org-a"), ids: ["alice", "alias"] };
    state.recovery.set("sess-new", twin);
    expect(await resolve(p)).toEqual(twin);
    state.sessions.set("sess-new", { ...twin, targetUserId: "alice" });
    expect(await resolve(p)).toMatchObject(twin);
    expect(await resolve()).toBeNull();
  });

  it("allows a verified run without a conversation to settle through its stored callback", async () => {
    state.runs.get("sess-new")!["conversationId"] = null;
    expect(await resolve()).toBeUndefined();
    expect(await resolve(runOf("bob", "org-a"))).toBeNull();
  });

  it("matches the trace of a forwarded proactive draft", async () => {
    const traceId = "proactivity_episode_helper";
    state.runs.get("sess-new")!["conversationId"] = traceId;
    state.sessions.set("sess-new", { ...ctx, triggerSource: "proactivity", traceId, resultForwardUrl: "https://example.org", suppressThreadReply: true });
    expect(await resolve()).toMatchObject({ traceId });
    state.runs.get("sess-new")!["conversationId"] = "proactivity_other_helper";
    expect(await resolve()).toBeNull();
  });

  it("checks scheduled delivery against the job's thread", async () => {
    Object.assign(state.runs.get("sess-new")!, { scheduledJobId: "job", conversationId: "scheduled_job_123" });
    state.recovery.set("sess-new", ctxFor("alice", "thread"));
    expect(await resolve()).toMatchObject({ conversationId: "thread" });
    state.recovery.set("sess-new", ctx);
    expect(await resolve()).toBeNull();
  });

  it("keeps a forward target for a new thread and an agent's own retry conversation", async () => {
    const row = state.runs.get("sess-new")!;
    Object.assign(row, { triggerSource: "automation", conversationId: null });
    const forward = { ...ctxFor("alice", ""), resultForwardUrl: "https://example.org/result" };
    state.recovery.set("sess-new", forward);
    expect(await resolve()).toEqual(forward);
    Object.assign(row, { userId: "agent", conversationId: agentRunConversationId("sess-new") });
    const own = { ...forward, senderId: "agent", conversationId: "thread" };
    state.recovery.set("sess-new", own);
    const p = runOf("agent", "org-a");
    expect(await resolve(p)).toEqual(own);
    row["conversationId"] = agentRunConversationId("other");
    expect(await resolve(p)).toBeNull();
  });
});

describe("POST /webhook/app/:appId: the sender writes the event's conversation", () => {
  const sender = (userId: string, orgId: string): Principal => ({ kind: "user", userId, ids: [userId, `spaces-${userId}`], orgId });
  async function deliver(p: Principal | undefined, body: unknown) {
    const res = { statusCode: 200, status(c: number) { this.statusCode = c; return this; }, json() { return this; } };
    let passed = false;
    const run = () => senderWritesConversation({ body } as never, res as never, () => { passed = true; });
    await (p ? runAs(p, run) : run());
    return { status: res.statusCode, passed };
  }
  const mention = (conversationId: string) => ({ eventType: "APP_MENTIONED", payload: { conversationId } });

  it("claims a thread Claw hasn't seen for the member who mentioned the agent in it", async () => {
    state.spacesOk.add("cthreadnew000000000000000|spaces-bob");
    expect(await deliver(sender("bob", "org-a"), mention("cthreadnew000000000000000"))).toEqual({ status: 200, passed: true });
    expect(state.conversations.get("cthreadnew000000000000000")).toMatchObject({ ownerUserId: "bob", orgId: "org-a" });
  });

  it("refuses a sender Spaces denies: 404, no run, nothing claimed", async () => {
    expect(await deliver(sender("carol", "org-c"), mention("cthreadnew000000000000000"))).toEqual({ status: 404, passed: false });
    expect(state.conversations.has("cthreadnew000000000000000")).toBe(false);
  });

  it("refuses an event with no principal, and leaves events that start no run alone", async () => {
    expect(await deliver(undefined, mention("chat-a"))).toEqual({ status: 404, passed: false });
    expect(await deliver(sender("carol", "org-c"), { eventType: "MESSAGE_EDITED", payload: { conversationId: "chat-a" } }))
      .toEqual({ status: 200, passed: true });
  });
});
