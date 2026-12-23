/**
 * The introspection tools see only the agents the calling run may see (acl/policies/agent.ts):
 * its person's view, or for an agent-owned run the org's global agents and itself. Org 1: A owns
 * the private "acme-legal", B owns the private "b-bot", "global-bot" is global, M is an agent
 * admin. C is in org 2. The real policies run; prisma's Agent reads are a small in-memory filter.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;
const state = vi.hoisted(() => ({
  agents: [] as Row[],
  admins: new Set<string>(),
  sql: [] as unknown[],
}));

/** The Agent where shapes the policies and tools use: orgId, slug, enabled, AND, OR of scope/owner/share/slug. */
function agentMatches(a: Row, where: Row | undefined): boolean {
  if (!where) return true;
  for (const [key, value] of Object.entries(where)) {
    if (key === "AND") { if (!(value as Row[]).every((w) => agentMatches(a, w))) return false; continue; }
    if (key === "OR") { if (!(value as Row[]).some((w) => agentMatches(a, w))) return false; continue; }
    if (key === "orgId_slug") { if (a["orgId"] !== value.orgId || a["slug"] !== value.slug) return false; continue; }
    if (key === "shares") { if (!(a["sharedWith"] ?? []).some((u: string) => value.some.userId.in.includes(u))) return false; continue; }
    if (value && typeof value === "object" && "in" in value) { if (!value.in.includes(a[key])) return false; continue; }
    if (a[key] !== value) return false;
  }
  return true;
}

vi.mock("../../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../../db.js", () => ({
  // Anything but these two models is one of get_agent_runs' SQL queries: keep its arguments.
  prisma: new Proxy({
    agent: {
      findFirst: vi.fn(async ({ where }: { where: Row }) => state.agents.find((a) => agentMatches(a, where)) ?? null),
      findUnique: vi.fn(async ({ where }: { where: Row }) => {
        const a = state.agents.find((row) => agentMatches(row, where));
        return a ? { ...a, skills: [], collections: [] } : null;
      }),
      findMany: vi.fn(async ({ where }: { where: Row }) =>
        state.agents.filter((a) => agentMatches(a, where)).map((a) => ({ ...a, skills: [], _count: { collections: 0 } }))),
    },
    agentRun: { findMany: vi.fn(async () => []) },
  } as Record<string, unknown>, {
    get: (models, name) => models[name as string] ?? (async (...args: unknown[]) => { state.sql.push(args); return []; }),
  }),
}));
vi.mock("../../middleware/agent-acl.js", () => ({
  isAgentAdmin: vi.fn(async (userId: string, orgId: string) => state.admins.has(`${orgId}|${userId}`)),
  isOrgAdmin: vi.fn(async () => false),
}));
vi.mock("../../services/agent-index/index.js", () => ({
  INDEX_KINDS: ["usage", "persona", "identity"],
  findAgents: vi.fn(async (orgId: string, _need: string, opts: { visible?: ReadonlySet<string> }) =>
    state.agents.filter((a) => a["orgId"] === orgId && opts.visible?.has(a["slug"])).map((a) => ({ slug: a["slug"], agentId: a["id"], score: 1, matchedKinds: ["identity"], evidence: "x" }))),
}));
vi.mock("../../services/tool-index/index.js", () => ({ listTools: vi.fn(), searchTools: vi.fn() }));
vi.mock("./fleet-stats.js", () => ({ handleGetFleetStats: vi.fn() }));
vi.mock("./agent-diagnostics.js", () => ({ handleGetAgentDiagnostics: vi.fn() }));
vi.mock("./agent-metrics.js", () => ({ handleGetAgentMetrics: vi.fn(), handleFindMetricSessions: vi.fn() }));

const { runAs } = await import("../../acl/principal.js");
type Principal = import("../../acl/principal.js").Principal;
const { handleAgentIntrospect } = await import("./agent-introspect.js");

const ORG1 = "org-1";
const ORG2 = "org-2";
const runOf = (userId: string, agentSlug: string, orgId = ORG1): Principal =>
  ({ kind: "run", userId, ids: [userId], orgId, sessionId: `sess-${userId}-${agentSlug}`, agentSlug });
const call = async (p: Principal, tool: string, params: Record<string, unknown> = {}) =>
  JSON.parse(await runAs(p, () => handleAgentIntrospect(tool, params, ORG1, p.kind === "service" ? undefined : p.userId))) as Record<string, any>;
const slugsOf = (out: Record<string, any>) => (out["agents"] as Row[]).map((a) => a["slug"]).sort();

beforeEach(() => {
  state.sql = [];
  state.admins = new Set([`${ORG1}|user-m`]);
  state.agents = [
    { id: "ag-1", slug: "acme-legal", orgId: ORG1, scope: "personal", ownerUserId: "user-a", enabled: true, systemPrompt: "A's secret prompt", config: {} },
    { id: "ag-2", slug: "b-bot", orgId: ORG1, scope: "personal", ownerUserId: "user-b", enabled: true, systemPrompt: "B's prompt", config: {} },
    { id: "ag-3", slug: "global-bot", orgId: ORG1, scope: "global", ownerUserId: "user-m", enabled: true, systemPrompt: "global", config: {} },
    { id: "ag-4", slug: "other", orgId: ORG2, scope: "global", ownerUserId: "user-c", enabled: true, systemPrompt: "org 2", config: {} },
  ];
});

describe("agent introspection: private agents", () => {
  it("a person's run lists and finds only the agents its person may see", async () => {
    const b = runOf("user-b", "b-bot");
    expect(slugsOf(await call(b, "list_agents"))).toEqual(["b-bot", "global-bot"]);
    expect(slugsOf(await call(b, "find_agents", { taskDescription: "legal review" }))).toEqual(["b-bot", "global-bot"]);
  });

  it("another member's private agent reads as missing: no config, no runs", async () => {
    const b = runOf("user-b", "b-bot");
    expect((await call(b, "get_agent_config", { slug: "acme-legal" }))["error"]).toBe('No agent with slug "acme-legal"');
    expect((await call(b, "get_agent_runs", { agentSlug: "acme-legal" }))["error"]).toBe('No agent with slug "acme-legal"');
    expect(state.sql).toEqual([]);
    // Its owner's run, and an agent admin's, do see it.
    expect((await call(runOf("user-a", "global-bot"), "get_agent_config", { slug: "acme-legal" }))["systemPrompt"]).toBe("A's secret prompt");
    expect(slugsOf(await call(runOf("user-m", "global-bot"), "list_agents"))).toEqual(["acme-legal", "b-bot", "global-bot"]);
  });

  it("get_agent_runs: an editor's figures cover every run of the agent, anyone else's only their own", async () => {
    const queried = () => state.sql.flat(3).flatMap((v) => (v && typeof v === "object" && "text" in v ? [(v as { text: string }).text] : []));
    // The agent's owner and an agent admin: their scope has the whole agent OR'd in.
    for (const p of [runOf("user-a", "acme-legal"), runOf("user-m", "global-bot")]) {
      state.sql = [];
      expect((await call(p, "get_agent_runs", { agentSlug: "acme-legal" }))["scope"]).toBe("all runs of this agent");
      expect(queried().some((t) => t.includes(" OR "))).toBe(true);
    }
    state.sql = [];
    expect((await call(runOf("user-b", "b-bot"), "get_agent_runs", { agentSlug: "global-bot" }))["scope"]).toBe("only your own runs of this agent");
    expect(queried().some((t) => t.includes(" OR "))).toBe(false);
  });

  it("get_agent_runs: every figure an admin gets is bound to the agent asked for, in the admin's org", async () => {
    await call(runOf("user-m", "global-bot"), "get_agent_runs", { agentSlug: "acme-legal" });
    expect(state.sql.length).toBeGreaterThan(0);
    for (const args of state.sql as unknown[][]) {
      const sql = (args[0] as string[]).join("?");
      expect(sql).toMatch(/"agentSlug" = \?\s+AND "orgId" = \?/);
      const at = (args[0] as string[]).findIndex((part) => part.endsWith('"agentSlug" = '));
      expect(args.slice(at + 1, at + 3)).toEqual(["acme-legal", ORG1]);
      const scope = args.find((v) => !!v && typeof v === "object" && ((v as { values?: unknown[] }).values?.length ?? 0) > 0) as { values: unknown[] };
      expect(scope.values).toContain("acme-legal");
      expect(scope.values).toContain(ORG1);
      expect(scope.values).not.toContain(ORG2);
    }
  });

  it("an agent-owned run sees the org's global agents and itself, not another private agent", async () => {
    const legal = runOf("agent", "acme-legal");
    expect(slugsOf(await call(legal, "list_agents"))).toEqual(["acme-legal", "global-bot"]);
    expect((await call(legal, "get_agent_config", { slug: "acme-legal" }))["slug"]).toBe("acme-legal");
    const bBot = runOf("agent", "b-bot");
    expect((await call(bBot, "get_agent_config", { slug: "acme-legal" }))["error"]).toMatch(/No agent/);
    expect(slugsOf(await call(bBot, "find_agents", { taskDescription: "x" }))).toEqual(["b-bot", "global-bot"]);
  });

  it("a run acting in another org, or no person, sees no agent of this one", async () => {
    const c = runOf("user-c", "other", ORG2);
    expect((await call(c, "list_agents"))["count"]).toBe(0);
    expect((await call(c, "get_agent_config", { slug: "global-bot" }))["error"]).toMatch(/No agent/);
    expect((await call({ kind: "service", name: "xyne-claw" }, "find_agents", { taskDescription: "x" }))["count"]).toBe(0);
  });
});
