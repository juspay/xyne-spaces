import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * The usage-pattern worker runs as the agent itself in its org, against the real backstop: it
 * writes that agent's shared usage file there and nothing else; no service writes memory files.
 */

const state = vi.hoisted(() => ({ tables: {} as Record<string, Array<Record<string, unknown>>> }));

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }), createTraceId: () => "t" }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({}) } }));
vi.mock("../config.js", () => ({ CONFIG: {} }));
vi.mock("../lib/llm-slot.js", () => ({ withGlobalLlmSlot: (_o: unknown, fn: () => unknown) => fn() }));
vi.mock("../services/usage-patterns/index.js", () => ({ synthesizeUsagePatterns: vi.fn(), usagePatternJob: vi.fn() }));
vi.mock("../services/agent-index/index.js", () => ({ hashContent: () => "h" }));
vi.mock("../db.js", async () => {
  const { memoryDb } = await import("../acl/memory-db.testkit.js");
  const db = memoryDb(new Proxy({}, {
    get: (_t, model: string) => state.tables[model],
    set: (_t, model: string, rows) => { state.tables[model] = rows; return true; },
  }) as never);
  return { prisma: db.client };
});

const { asAgentInOrg } = await import("./usage-pattern-worker.js");
const { getFile, upsertFile } = await import("../services/agentMemoryFiles.js");
const { grantsFor, runAs } = await import("../acl/principal.js");
const { servicePrincipal } = await import("../acl/identity.js");
const { prisma } = await import("../db.js");

const file = (orgId: string, agentSlug: string, userId: string | null = null) =>
  ({ id: `${orgId}-${agentSlug}-${userId ?? "shared"}`, orgId, agentSlug, userId, name: "usage-patterns.md", content: "old", loadInPrompt: false, sortOrder: 50, updatedBy: "x", updatedAt: new Date(), createdAt: new Date() });

beforeEach(() => {
  state.tables = {
    AgentMemoryFile: [file("org-1", "other"), file("org-2", "helper"), file("org-1", "other", "u1")],
  };
});

// The file holds its text's marker (G4); the text itself is at the data plane.
const NEW = "⟦text:t_000000000000000000000001⟧";
const write = (agentSlug: string, orgId: string) =>
  upsertFile({ agentSlug, owner: { orgId }, name: "usage-patterns.md", content: { marker: NEW }, updatedBy: "usage-patterns" });

describe("usage-pattern worker principal", () => {
  it("writes the agent's shared usage file in its org", async () => {
    await asAgentInOrg("org-1", "helper", () => write("helper", "org-1"));
    const rows = state.tables["AgentMemoryFile"]!.filter((r) => r["agentSlug"] === "helper" && r["orgId"] === "org-1");
    expect(rows).toHaveLength(1);
    expect(rows[0]!["content"]).toBe(NEW);
  });

  it("can't see or write another agent's files in the org, or its own slug in another org", async () => {
    await expect(asAgentInOrg("org-1", "helper", () => getFile("other", { orgId: "org-1" }, "usage-patterns.md"))).resolves.toBeNull();
    await expect(asAgentInOrg("org-1", "helper", () => write("other", "org-1"))).rejects.toThrow(/acl/);
    await expect(asAgentInOrg("org-1", "helper", () => write("helper", "org-2"))).rejects.toThrow(/acl/);
    await expect(asAgentInOrg("org-1", "helper", () => prisma.agentMemoryFile.deleteMany({ where: {} }))).resolves.toEqual({ count: 0 });
    expect(state.tables["AgentMemoryFile"]!.map((r) => r["content"])).toEqual(["old", "old", "old"]);
  });

  it("the scheduler service no longer reads or writes memory files", async () => {
    await expect(runAs(servicePrincipal("scheduler"), () => write("helper", "org-1"))).rejects.toThrow(/not open to the scheduler/);
    await expect(runAs(servicePrincipal("scheduler"), () => prisma.agentMemoryFile.findMany({}))).rejects.toThrow(/not open to the scheduler/);
  });

  it("opens only the org's runs of the agent and its callers, none on a person's credentials, for reading", async () => {
    const grants = await asAgentInOrg("org-1", "helper", async () => ({ read: grantsFor("AgentRun"), write: grantsFor("AgentRun", "write") }));
    expect(grants.read).toEqual([
      { orgId: "org-1", agentSlug: "helper", usedUserToken: false },
      { orgId: "org-1", usedUserToken: false, toolsUsed: { has: "call-agent" } },
    ]);
    expect(grants.write).toEqual([]);
  });
});
