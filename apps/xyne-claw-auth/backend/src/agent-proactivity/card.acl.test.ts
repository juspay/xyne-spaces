/**
 * The nightly routing-card sweep reads the questions an agent was tagged with as the agent's
 * owner (an editor, whom agentView lets read other people's tagged runs), and never rewrites a
 * card without them when it can't read them.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;
const state = vi.hoisted(() => ({
  agents: [] as Row[],
  runsReadAs: [] as unknown[],
  savedAs: [] as unknown[],
  generated: [] as Row[],
  saved: [] as Row[],
}));

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../config.js", () => ({ CONFIG: { xyneClawUrl: "http://claw" } }));
vi.mock("../lib/internal-call.js", () => ({ runtimeAuthHeaders: () => ({}) }));
vi.mock("../lib/http.js", () => ({ usageHeaders: () => ({}) }));
vi.mock("../lib/spaces-db.js", () => ({ getWorkspaceIdForUser: vi.fn(async () => "ws-1") }));
vi.mock("./spaces-scope.js", () => ({ publicChannels: vi.fn(async (_who: unknown, ids: string[]) => new Set(ids)) }));
vi.mock("../lib/safe-fetch.js", () => ({
  internalFetch: vi.fn(async (_url: string, init: { body: string }) => {
    state.generated.push(JSON.parse(init.body) as Row);
    return { ok: true, status: 200, json: async () => ({ success: true, data: { card: "routes legal questions" } }) };
  }),
}));
// An editor of the agent reads its tagged runs: here only its owner.
vi.mock("../acl/policies/agent-run.js", () => ({
  agentView: vi.fn(async (p: Row, slug: string) => p["kind"] === "user" && state.agents.some((a) => a["slug"] === slug && a["ownerUserId"] === p["userId"])),
}));
vi.mock("../acl/identity.js", () => ({
  userPrincipal: async (userId: string, orgId: string) => ({ kind: "user", userId, ids: [userId], orgId }),
  agentPrincipal: (orgId: string, agentSlug: string) => ({ kind: "run", userId: "agent", ids: ["agent"], orgId, agentSlug, sessionId: "s" }),
  servicePrincipal: (name: string) => ({ kind: "service", name }),
}));
vi.mock("../db.js", async () => {
  const { currentPrincipal } = await import("../acl/principal.js");
  return {
    prisma: {
      agent: {
        findMany: vi.fn(async () => state.agents.map((a) => ({ id: a["id"], slug: a["slug"], orgId: a["orgId"], ownerUserId: a["ownerUserId"] }))),
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
          const a = state.agents.find((row) => row["id"] === where.id);
          return a ? { ...a, skills: [], updatedAt: new Date(0) } : null;
        }),
        updateMany: vi.fn(async ({ data }: { data: Row }) => { state.savedAs.push(currentPrincipal()); state.saved.push(data); return { count: 1 }; }),
      },
      agentRun: {
        findMany: vi.fn(async () => {
          state.runsReadAs.push(currentPrincipal());
          return [{ task: "can you review this NDA?", result: "Sure", channelId: "chan-1", startedAt: new Date() }];
        }),
      },
    },
  };
});

const { refreshStaleRoutingCards } = await import("./card.js");

const agent = (over: Row): Row => ({
  id: "ag-1", slug: "acme-legal", orgId: "org-1", ownerUserId: "user-a", name: "Legal", description: "", systemPrompt: "p",
  spacesAppUserId: "bot-1", config: {}, ...over,
});

beforeEach(() => {
  state.runsReadAs = [];
  state.generated = [];
  state.saved = [];
  state.savedAs = [];
});

describe("nightly routing-card sweep", () => {
  it("reads the agent's tagged questions as its owner, in its org, and writes them into the card", async () => {
    state.agents = [agent({})];
    expect(await refreshStaleRoutingCards()).toEqual({ checked: 1, failed: 0 });
    expect(state.runsReadAs).toEqual([expect.objectContaining({ kind: "user", userId: "user-a", orgId: "org-1" })]);
    expect(state.generated[0]?.["asked"]).toEqual([{ question: "can you review this NDA?", reply: "Sure" }]);
    expect(state.saved).toHaveLength(1);
  });

  it("an agent with no owner keeps a card it has rather than rewrite it without the questions", async () => {
    const card = { text: "old card with questions", sourceHash: "stale", generatedAt: new Date(0).toISOString() };
    state.agents = [agent({ ownerUserId: null, config: { proactivity: { generated: card } } })];
    expect(await refreshStaleRoutingCards()).toEqual({ checked: 1, failed: 0 });
    expect(state.runsReadAs).toEqual([]);
    expect(state.generated).toEqual([]);
    expect(state.saved).toEqual([]);
  });

  it("an agent with no owner and no card writes its first one as itself, in its org", async () => {
    state.agents = [agent({ ownerUserId: null })];
    expect(await refreshStaleRoutingCards()).toEqual({ checked: 1, failed: 0 });
    expect(state.runsReadAs).toEqual([]);
    expect(state.savedAs).toEqual([expect.objectContaining({ kind: "run", userId: "agent", orgId: "org-1", agentSlug: "acme-legal" })]);
  });
});
