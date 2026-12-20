import { beforeEach, describe, expect, it, vi } from "vitest";
import { currentPrincipal, runAs, type Principal } from "../acl/principal.js";

/**
 * Who routes/webhook.ts acts as (routes/webhook-acl.ts). A run token settles only its own run:
 * when its session was never registered, the conversation fallback (body conversationId +
 * agentSlug) resolves only to the token's own person and a conversation it may write. Spaces
 * automations and events act as the person (or agent) they name.
 */

const state = vi.hoisted(() => ({
  sessions: new Map<string, unknown>(),
  byConv: new Map<string, unknown>(),
  conversations: new Map<string, { ownerUserId: string; orgId: string }>(),
  users: new Map<string, string>(),
  setSession: [] as string[],
  spacesOk: new Set<string>(),
}));

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

vi.mock("../lib/session-context.js", () => ({
  getSession: vi.fn(async (sid: string) => state.sessions.get(sid) ?? null),
  getSessionByConv: vi.fn(async (conv: string, slug: string) => state.byConv.get(`${conv}:${slug}`) ?? null),
  setSession: vi.fn(async (sid: string) => { state.setSession.push(sid); }),
}));
vi.mock("../queue/run-recovery-worker.js", () => ({ getRecoveryContextForSession: vi.fn(async () => null) }));
vi.mock("../lib/conversation-access.js", () => ({
  baseConversationId: (id: string) => id.split("__branch__")[0] || undefined,
  checkConversationAccess: vi.fn(async (conv: string, userId: string) => (state.spacesOk.has(`${conv}|${userId}`) ? "ok" : "denied")),
}));
vi.mock("../lib/users-jit.js", () => ({
  userIdAliasesFor: vi.fn(async (id: string) => [id]),
  resolveClawUserIdForSpacesIdentity: vi.fn(async (spacesId: string) => (spacesId.startsWith("spaces-") ? spacesId.slice(7) : undefined)),
  ensureUserExists: vi.fn(async () => undefined),
}));

// The Conversation scope (acl/backstop.ts), by hand: a person finds only their own row.
function mine(id: string) {
  const p = currentPrincipal();
  const row = state.conversations.get(id);
  return p && p.kind !== "service" && row && p.ids.includes(row.ownerUserId) && row.orgId === p.orgId ? { id } : null;
}
vi.mock("../db.js", () => ({
  prisma: {
    conversation: {
      createMany: vi.fn(async ({ data }: { data: Array<{ id: string; ownerUserId: string; orgId: string }> }) => {
        for (const row of data) if (!state.conversations.has(row.id)) state.conversations.set(row.id, row);
        return { count: 1 };
      }),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => mine(where.id)),
    },
    user: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (state.users.has(where.id) ? { orgId: state.users.get(where.id) } : null)) },
    agent: { findUnique: vi.fn(async () => ({ spacesAppId: "app-1", orgId: "org-a", slug: "helper" })) },
  },
}));

const { resolveResultContext, automationPrincipal, senderWritesConversation } = await import("./webhook-acl.js");

const runOf = (userId: string, orgId: string): Principal => ({ kind: "run", userId, ids: [userId], orgId, sessionId: "sess-new", agentSlug: "helper" });
const ctxFor = (owner: string, conversationId: string) => ({ conversationId, agentSlug: "helper", senderId: owner, mentionedUserId: "", responseMode: "conversation" });

beforeEach(() => {
  state.sessions.clear();
  state.byConv.clear();
  state.conversations.clear();
  state.setSession = [];
  state.spacesOk = new Set();
  state.users = new Map([["alice", "org-a"], ["bob", "org-a"], ["carol", "org-c"]]);
  state.conversations.set("chat-a", { ownerUserId: "alice", orgId: "org-a" });
  state.conversations.set("chat-b", { ownerUserId: "bob", orgId: "org-a" });
  state.byConv.set("chat-a:helper", ctxFor("alice", "chat-a"));
  state.byConv.set("chat-b:helper", ctxFor("bob", "chat-b"));
});

describe("/webhook/result conversation fallback", () => {
  it("resolves the token run's own conversation and remembers it under the session", async () => {
    const ctx = await runAs(runOf("alice", "org-a"), () => resolveResultContext("sess-new", "chat-a", "helper", undefined));
    expect(ctx).toMatchObject({ conversationId: "chat-a" });
    expect(state.setSession).toEqual(["sess-new"]);
  });

  it("refuses another person's conversation in the same org, and caches nothing", async () => {
    const ctx = await runAs(runOf("alice", "org-a"), () => resolveResultContext("sess-new", "chat-b", "helper", undefined));
    expect(ctx).toBeNull();
    expect(state.setSession).toEqual([]);
    expect(state.conversations.get("chat-b")).toEqual({ ownerUserId: "bob", orgId: "org-a" });
  });

  it("refuses a context naming the run's person in a conversation someone else owns", async () => {
    state.byConv.set("chat-b:helper", ctxFor("alice", "chat-b"));
    expect(await runAs(runOf("alice", "org-a"), () => resolveResultContext("sess-new", "chat-b", "helper", undefined))).toBeNull();
    expect(state.setSession).toEqual([]);
  });

  it("refuses a run from another org", async () => {
    expect(await runAs(runOf("carol", "org-c"), () => resolveResultContext("sess-new", "chat-a", "helper", undefined))).toBeNull();
    expect(await runAs(runOf("carol", "org-c"), () => resolveResultContext("sess-new", "chat-b", "helper", undefined))).toBeNull();
    expect(state.setSession).toEqual([]);
  });

  it("uses the registered session as is, without the fallback", async () => {
    state.sessions.set("sess-known", ctxFor("alice", "chat-a"));
    const ctx = await runAs(runOf("alice", "org-a"), () => resolveResultContext("sess-known", "chat-b", "helper", undefined));
    expect(ctx).toMatchObject({ conversationId: "chat-a" });
  });
});

describe("Spaces automations act as who they name", () => {
  it("a person's automation runs as that person, by their canonical id and the Spaces id", async () => {
    const p = await automationPrincipal({ sessionId: "s1", userId: "spaces-bob" }, "helper", "org-a");
    expect(p).toMatchObject({ kind: "user", userId: "bob", orgId: "org-a" });
    expect(p && p.kind === "user" ? p.ids : []).toEqual(expect.arrayContaining(["bob", "spaces-bob"]));
  });

  it("the agent's own automation runs as the agent, in its org", async () => {
    expect(await automationPrincipal({ sessionId: "s1", runAs: "agent" }, "helper", "org-a"))
      .toMatchObject({ kind: "run", userId: "agent", ids: ["agent"], orgId: "org-a", sessionId: "s1" });
  });

  it("no principal for an unknown person or a missing session", async () => {
    expect(await automationPrincipal({ sessionId: "s1", userId: "nobody" }, "helper", "org-a")).toBeNull();
    expect(await automationPrincipal({ userId: "spaces-bob" }, "helper", "org-a")).toBeNull();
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
    state.spacesOk.add("thread-new|spaces-bob");
    expect(await deliver(sender("bob", "org-a"), mention("thread-new"))).toEqual({ status: 200, passed: true });
    expect(state.conversations.get("thread-new")).toMatchObject({ ownerUserId: "bob", orgId: "org-a" });
  });

  it("refuses a sender Spaces denies: 404, no run, nothing claimed", async () => {
    expect(await deliver(sender("carol", "org-c"), mention("thread-new"))).toEqual({ status: 404, passed: false });
    expect(state.conversations.has("thread-new")).toBe(false);
  });

  it("refuses an event with no principal, and leaves events that start no run alone", async () => {
    expect(await deliver(undefined, mention("chat-a"))).toEqual({ status: 404, passed: false });
    expect(await deliver(sender("carol", "org-c"), { eventType: "MESSAGE_EDITED", payload: { conversationId: "chat-a" } }))
      .toEqual({ status: 200, passed: true });
  });
});
