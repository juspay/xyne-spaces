import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Two people and one agent in one Spaces thread, against the real rules (acl/backstop.ts over an
 * in-memory store). A and B are members of the thread, D is in their org but not in the thread, C is in
 * another org. What each of them gets while A's run is active, or done.
 */

const THREAD = "cthread100000000000000000";
const state = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  members: new Set<string>(),
  slotOwner: null as { sessionId: string } | null,
  controls: [] as string[],
  traces: {} as Record<string, Record<string, unknown>>,
}));

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("./conversation-access.js", () => ({
  baseConversationId: (id: string | null | undefined) => (id ? id.split("__branch__")[0] : undefined),
  checkConversationAccess: vi.fn(async (_id: string, userId: string) => (state.members.has(userId) ? "ok" : "denied")),
}));
vi.mock("../db.js", async () => {
  const { memoryDb } = await import("../acl/memory-db.testkit.js");
  const db = memoryDb(new Proxy({}, {
    get: (_t, model: string) => state.tables[model],
    set: (_t, model: string, rows) => { state.tables[model] = rows; return true; },
  }) as never);
  return { prisma: db.client };
});
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({ get: async () => null, pttl: async () => -1 }) } }));
vi.mock("../queue/run-execution-queue.js", () => ({ getRunExecutionQueue: () => ({ getJob: async () => null }) }));
vi.mock("./message-queue.js", () => ({ getSlotOwner: vi.fn(async () => state.slotOwner) }));
vi.mock("./run-control.js", () => {
  const act = (action: string) => async (sessionId: string, userId: string) => {
    state.controls.push(`${action}:${sessionId}:${userId}`);
    // The interrupted turn wraps up and its callback closes the row.
    for (const r of state.tables["AgentRun"]!) if (r["sessionId"] === sessionId) r["status"] = "completed";
    return { status: 200, body: { status: "interrupt_requested" } };
  };
  return { cancelRun: act("cancel"), interruptRun: act("interrupt") };
});
vi.mock("./local-harness.js", () => ({ TURN_HANDOFF_SUMMARY_FALLBACK: "x", relayResult: vi.fn(), requestLocalHarnessInterrupt: vi.fn() }));
vi.mock("../repositories/localHarnessRepository.js", () => ({ localHarnessRepository: { findActiveByConversation: async () => null } }));
vi.mock("./internal-call.js", () => ({ runtimeAuthHeaders: () => ({}) }));
vi.mock("./safe-fetch.js", () => ({
  internalFetch: vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ data: { runs: Object.entries(state.traces).map(([sid, data], i) => ({ fileName: `debug-run-${1_700_000_000_000 + i}-${sid}.json`, data })) } }),
  })),
}));
vi.mock("../services/storageService.js", () => ({
  gcsService: {
    listFiles: vi.fn(async (prefix: string) => Object.keys(state.traces).map((sid, i) => `${prefix}debug-run-${1_700_000_000_000 + i}-${sid}.json`)),
    getFileBuffer: vi.fn(async (path: string) => Buffer.from(JSON.stringify(state.traces[/debug-run-\d+-(.+)\.json$/.exec(path)![1]!]))),
  },
}));

const { runAs } = await import("../acl/principal.js");
type Principal = import("../acl/principal.js").Principal;
const { sharedRuns } = await import("../acl/policies/agent-run.js");
const { agentRunRepository } = await import("../repositories/agentRunRepository.js");
const { awaitTurnHandoff } = await import("./run-turn-handoff.js");
const { handleStatus } = await import("./webhook-commands/status.js");
const { handleDebug } = await import("./webhook-commands/debug.js");

const user = (userId: string, orgId = "org-1"): Principal => ({ kind: "user", userId, ids: [userId], orgId });
const [A, B, C, D] = [user("a"), user("b"), user("c", "org-2"), user("d")];

const run = (sessionId: string, userId: string, over: Record<string, unknown> = {}) => ({
  id: `row-${sessionId}`, sessionId, userId, orgId: "org-1", agentSlug: "helper", conversationId: THREAD,
  status: "completed", usedUserToken: false, startedAt: new Date(1_700_000_000_000), completedAt: null,
  toolInvocations: [{ toolCallId: `call-${sessionId}`, toolName: "search" }], ...over,
});

async function command(p: Principal, handler: (ctx: never) => Promise<void>): Promise<{ replies: string[]; files: string[] }> {
  const out = { replies: [] as string[], files: [] as string[] };
  const ctx = {
    agent: { slug: "helper", name: "Helper" },
    payload: { conversationId: THREAD, channelId: "chan", userId: "x" },
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    reply: async (text: string) => { out.replies.push(text); },
    attach: async (f: { content: string }) => { out.files.push(f.content); },
  };
  await runAs(p, () => handler(ctx as never));
  return out;
}

beforeEach(() => {
  state.members = new Set(["a", "b"]);
  state.slotOwner = null;
  state.controls = [];
  state.traces = {};
  state.tables = {
    Conversation: [{ id: THREAD, ownerUserId: "a", orgId: "org-1", kind: "thread", agentSlug: null }],
    AgentRun: [],
    Agent: [],
  };
});

describe("a teammate's new message while A's run is active", () => {
  const send = (p: Principal) => runAs(p, () => awaitTurnHandoff({ conversationId: THREAD, agentSlug: "helper", userId: "x", currentSessionId: "sess-new" }));

  it.each([false, true])("wraps A's turn up first (A's own credential used: %s)", async (usedUserToken) => {
    state.tables["AgentRun"] = [run("sess-a", "a", { status: "running", usedUserToken })];
    expect(await send(B)).toEqual({ handedOff: true, reason: "remote_wrapped_up" });
    expect(state.controls).toEqual(["interrupt:sess-a:a"]);
  });

  it("never touches the turn for someone outside the thread or the org", async () => {
    state.tables["AgentRun"] = [run("sess-a", "a", { status: "running" })];
    for (const p of [C, D]) expect(await send(p)).toEqual({ handedOff: false, reason: "no_active_run" });
    expect(state.controls).toEqual([]);
  });
});

describe("a digital twin's runs, one owner's each", () => {
  it("aren't the thread's: a teammate neither sees nor stops another owner's", async () => {
    state.tables["AgentRun"] = [run("sess-twin", "a", { agentSlug: "digital-twin", status: "running" })];
    const got = await runAs(B, () => awaitTurnHandoff({ conversationId: THREAD, agentSlug: "digital-twin", userId: "b", currentSessionId: "sess-new" }));
    expect(got).toEqual({ handedOff: false, reason: "no_active_run" });
    expect(state.controls).toEqual([]);
    expect(await runAs(B, () => sharedRuns(B, THREAD, "digital-twin"))).toBe(false);
  });
});

describe("a teammate's earlier runs, for source links", () => {
  const seen = (p: Principal) => runAs(p, async () => {
    await sharedRuns(p, THREAD, "helper");
    return (await agentRunRepository.listByConversation(THREAD, p.kind === "service" ? "" : p.userId)).map((r) => r.sessionId).sort();
  });

  it("shares this agent's runs with the thread, not one that used A's credential, nor another agent's", async () => {
    state.tables["AgentRun"] = [run("s-shared", "a"), run("s-private", "a", { usedUserToken: true }), run("s-other-agent", "a", { agentSlug: "other" })];
    expect(await seen(B)).toEqual(["s-shared"]);
    expect(await seen(A)).toEqual(["s-other-agent", "s-private", "s-shared"]);
    for (const p of [C, D]) expect(await seen(p)).toEqual([]);
  });

  it("lets a teammate read, never change, them", async () => {
    state.tables["AgentRun"] = [run("s-shared", "a", { status: "running" })];
    const changed = await runAs(B, async () => {
      await sharedRuns(B, THREAD, "helper");
      return agentRunRepository.failIfRunning("s-shared", "nope");
    });
    expect(changed).toBe(0);
  });
});

describe("/status", () => {
  it("shows a teammate A's active run", async () => {
    state.tables["AgentRun"] = [run("sess-a", "a", { status: "running" })];
    state.slotOwner = { sessionId: "sess-a" };
    expect((await command(B, handleStatus)).replies.join()).toContain("sess-a");
  });

  it("says only that the run is private when it used A's credential", async () => {
    state.tables["AgentRun"] = [run("sess-a", "a", { status: "running", usedUserToken: true }), run("sess-b-old", "b")];
    state.slotOwner = { sessionId: "sess-a" };
    const { replies } = await command(B, handleStatus);
    expect(replies).toEqual([expect.stringContaining("private to whoever started it")]);
    expect(replies.join()).not.toMatch(/sess-|search/);
  });
});

describe("/debug", () => {
  const trace = (sessionId: string) => ({ sessionId, events: [], task: `task of ${sessionId}` });

  it("posts a teammate's shared trace, never one that used A's credential", async () => {
    state.tables["AgentRun"] = [run("sess-shared", "a"), run("sess-private", "a", { usedUserToken: true })];
    state.traces = { "sess-shared": trace("sess-shared"), "sess-private": trace("sess-private") };
    expect((await command(B, (ctx) => handleDebug(ctx, "latest"))).files).toHaveLength(1);
    const all = await command(B, (ctx) => handleDebug(ctx, "all"));
    expect(all.files.join()).toContain("sess-shared");
    expect(all.files.join()).not.toContain("sess-private");
  });

  it("doesn't fall back to a private trace when the shared run has none", async () => {
    state.tables["AgentRun"] = [run("sess-shared", "a"), run("sess-private", "a", { usedUserToken: true })];
    state.traces = { "sess-private": trace("sess-private") };
    const out = await command(B, (ctx) => handleDebug(ctx, "latest"));
    expect(out.files).toEqual([]);
    expect(out.replies.join()).toContain("no execution trace");
  });
});
