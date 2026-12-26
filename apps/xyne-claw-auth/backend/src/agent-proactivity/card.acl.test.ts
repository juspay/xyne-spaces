/**
 * The nightly routing-card sweep writes each card from the agent's name, description, tools and
 * skills only. Run tasks and answers are markers (G4), so it never reads anyone's tagged runs.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;
const state = vi.hoisted(() => ({
  agents: [] as Row[],
  runReads: 0,
  savedAs: [] as unknown[],
  generated: [] as Row[],
  saved: [] as Row[],
}));

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../config.js", () => ({ CONFIG: { xyneClawUrl: "http://claw" } }));
vi.mock("../lib/internal-call.js", () => ({ runtimeAuthHeaders: () => ({}) }));
vi.mock("../lib/http.js", () => ({ usageHeaders: () => ({}) }));
vi.mock("../lib/safe-fetch.js", () => ({
  internalFetch: vi.fn(async (_url: string, init: { body: string }) => {
    state.generated.push(JSON.parse(init.body) as Row);
    return { ok: true, status: 200, json: async () => ({ success: true, data: { card: "routes legal questions" } }) };
  }),
}));
vi.mock("../acl/identity.js", () => ({
  userPrincipal: async (userId: string, orgId: string) => ({ kind: "user", userId, ids: [userId], orgId: userId === "left-user" ? undefined : orgId }),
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
          state.runReads += 1;
          return [];
        }),
      },
    },
  };
});

const { refreshStaleRoutingCards } = await import("./card.js");

const agent = (over: Row): Row => ({
  id: "ag-1", slug: "acme-legal", orgId: "org-1", ownerUserId: "user-a", name: "Legal", description: "Reviews contracts",
  activePromptVersion: 3, spacesAppUserId: "bot-1", config: {}, ...over,
});

beforeEach(() => {
  state.runReads = 0;
  state.generated = [];
  state.saved = [];
  state.savedAs = [];
});

describe("nightly routing-card sweep", () => {
  it("writes the card from the agent's own fields, without its tagged runs or its prompt", async () => {
    state.agents = [agent({})];
    expect(await refreshStaleRoutingCards()).toEqual({ checked: 1, failed: 0 });
    expect(state.runReads).toBe(0);
    expect(state.generated).toEqual([{ name: "Legal", description: "Reviews contracts", tools: [], skills: [], asked: [] }]);
    expect(state.saved).toHaveLength(1);
  });

  it("refreshes an agent with no owner the same way", async () => {
    const card = { text: "old card", sourceHash: "stale", generatedAt: new Date(0).toISOString() };
    state.agents = [agent({ ownerUserId: null, config: { proactivity: { generated: card } } })];
    expect(await refreshStaleRoutingCards()).toEqual({ checked: 1, failed: 0 });
    expect(state.runReads).toBe(0);
    expect(state.generated).toHaveLength(1);
    expect(state.saved).toHaveLength(1);
  });

  it("an agent whose owner is no longer in its org writes its card as itself", async () => {
    state.agents = [agent({ ownerUserId: "left-user" })];
    expect(await refreshStaleRoutingCards()).toEqual({ checked: 1, failed: 0 });
    expect(state.savedAs).toEqual([expect.objectContaining({ kind: "run", userId: "agent", orgId: "org-1", agentSlug: "acme-legal" })]);
  });

  it("an agent with no owner writes its card as itself, in its org", async () => {
    state.agents = [agent({ ownerUserId: null })];
    expect(await refreshStaleRoutingCards()).toEqual({ checked: 1, failed: 0 });
    expect(state.runReads).toBe(0);
    expect(state.savedAs).toEqual([expect.objectContaining({ kind: "run", userId: "agent", orgId: "org-1", agentSlug: "acme-legal" })]);
  });
});
