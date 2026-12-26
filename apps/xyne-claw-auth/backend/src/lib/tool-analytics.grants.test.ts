import { expect, it, vi } from "vitest";

/** The server named for an unused bare grant is one the agent's org can see. */
const { memoryDb } = await import("../acl/memory-db.testkit.js");
const tools = { direct: ["foo", "bar"] };
const db = memoryDb({
  Agent: ["org-a", "org-b"].map((orgId) => ({ id: `ag-${orgId}`, slug: "helper", orgId, config: { tools }, delegationTier: "standard" })),
  McpServer: [{ id: "s1", type: "orgb-conn", enabled: true, custom: { orgId: "org-b", status: "approved" } }],
});
const all = [{ slug: "bar", source: "builtin" }, { slug: "orgb-conn__foo", source: "mcp:orgb-conn" }];
vi.mock("../db.js", () => ({ prisma: { ...db.client, agent: db.client["agent"], mcpServer: db.client["mcpServer"], tool: { findMany: async () => all } } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("./metrics-core.js", async (original) => ({
  ...(await original<object>()),
  runAnalytics: async () => ["org-a", "org-b"].map((org_id) => ({ agent_slug: "helper", org_id, observed: [] })),
  statsWindowPredicate: () => ({}),
}));
const { fetchUnusedGrants } = await import("./tool-analytics.js");
const { runAs } = await import("../acl/principal.js");

it("names another org's custom connector to that org only", async () => {
  const { unusedGrants } = await runAs({ kind: "service", name: "scheduler" }, () => fetchUnusedGrants({} as never));
  const serverOf = (orgId: string, grant: string) => unusedGrants.find((g) => g.orgId === orgId && g.grant === grant)?.server;
  expect(serverOf("org-a", "foo")).toBeNull();
  expect(serverOf("org-b", "foo")).toBe("orgb-conn");
  expect(serverOf("org-a", "bar")).toBe("builtin");
});
