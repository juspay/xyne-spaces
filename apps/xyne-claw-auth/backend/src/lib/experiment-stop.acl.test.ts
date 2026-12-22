import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Stopping another person's work, through the real cancel (run-control.ts cancelRun) and the real run rule
 * (acl/backstop.ts): the runtime only aborts, so the data plane must hear of it too.
 */
const m = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  admins: new Set<string>(),
  dataPlane: [] as string[],
  experiment: null as Record<string, unknown> | null,
}));

vi.mock("../config.js", () => ({ CONFIG: { xyneClawUrl: "http://claw.local" } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../db.js", async () => {
  const { memoryDb } = await import("../acl/memory-db.testkit.js");
  return {
    prisma: memoryDb(new Proxy({}, {
      get: (_t, model: string) => m.tables[model],
      set: (_t, model: string, rows) => { m.tables[model] = rows; return true; },
    }) as never).client,
  };
});
vi.mock("../middleware/agent-acl.js", () => ({
  isAgentAdmin: vi.fn(async (userId: string) => m.admins.has(userId)),
  isOrgAdmin: vi.fn(async () => false),
}));
vi.mock("./conversation-access.js", () => ({ baseConversationId: (id: string) => id, checkConversationAccess: vi.fn(async () => "ok") }));
vi.mock("./start-run.js", () => ({ startRun: vi.fn(), prepareRun: vi.fn(), persistRunStart: vi.fn() }));
vi.mock("./claw-fetch.js", () => ({ fetchClawRunWithRetry: vi.fn() }));
vi.mock("./safe-fetch.js", () => ({ internalFetch: vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 })) }));
vi.mock("./service-assertion.js", () => ({ serviceAuthHeaders: () => ({}) }));
vi.mock("./data-plane.js", () => ({ cancelDataPlaneRun: vi.fn(async (sid: string) => void m.dataPlane.push(sid)) }));
vi.mock("./run-bridge.js", () => ({ armHeadlessFinalizeCheck: vi.fn(), isScheduledOrAutomationEvent: () => false, postBrokenSseTerminalCallback: vi.fn() }));
vi.mock("../repositories/index.js", () => ({
  experimentRepository: { findActiveByConversation: vi.fn(async () => m.experiment), update: vi.fn(async () => undefined) },
}));
vi.mock("./loop-sequence.js", () => ({ stopSequencesInThread: vi.fn(async () => 0) }));
vi.mock("./experiment.js", async () => {
  const { cancelRun } = await import("./run-control.js");
  return { cancelRunSession: async (sid: string, userId: string) => void (await cancelRun(sid, userId)) };
});
vi.mock("./experiment-bundle.js", () => ({}));
vi.mock("../services/userMemoryFetcher.js", () => ({}));
vi.mock("./spaces-generated-file.js", () => ({}));

const { runAs } = await import("../acl/principal.js");
const { handleExperimentCommand } = await import("./webhook-commands/experiment.js");

const stop = async (userId: string): Promise<string[]> => {
  const replies: string[] = [];
  const ctx = {
    agent: { slug: "helper" }, payload: { conversationId: "conv", userId },
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, reply: async (t: string) => void replies.push(t),
  };
  await runAs({ kind: "user", userId, ids: [userId], orgId: "org-1" }, () => handleExperimentCommand(ctx as never, { sub: "stop" } as never));
  return replies;
};

beforeEach(() => {
  m.dataPlane = [];
  m.admins = new Set(["admin"]);
  m.experiment = { id: "ex-1", userId: "a", orgId: "org-1", currentSessionId: "sess-epoch", checkerSessionIds: ["sess-check"], sequenceId: null };
  const run = (sessionId: string) => ({ id: sessionId, sessionId, userId: "a", orgId: "org-1", agentSlug: "helper", conversationId: "conv", status: "running", usedUserToken: false });
  m.tables = { AgentRun: [run("sess-epoch"), run("sess-check")], Conversation: [], Agent: [] };
});

describe("/experiment stop", () => {
  it.each(["a", "admin"])("by %s cancels the epoch and its checker at the data plane", async (userId) => {
    await stop(userId);
    expect(m.dataPlane.sort()).toEqual(["sess-check", "sess-epoch"]);
  });

  it("by another member stops nothing", async () => {
    expect((await stop("b")).join()).toContain("Only the requester or an agent admin");
    expect(m.dataPlane).toEqual([]);
  });
});
