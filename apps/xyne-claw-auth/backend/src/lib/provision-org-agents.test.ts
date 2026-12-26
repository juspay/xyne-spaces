import { beforeEach, expect, it, vi } from "vitest";

/** A new org's default agents are the default org's global ones, with their global skills. */
const db = vi.hoisted(() => ({
  agent: { findMany: vi.fn(async () => []), findFirst: vi.fn(async (): Promise<unknown> => null), upsert: vi.fn() },
  tool: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
  mcpServer: { findMany: vi.fn(async () => [{ type: "acme" }]) },
}));
const defaultOrg = vi.hoisted(() => vi.fn(async (): Promise<string | null> => "org-default"));
vi.mock("../db.js", () => ({ prisma: db }));
vi.mock("./connector-visibility.js", () => ({ visibleToolsWhere: async (orgId: string) => ({ org: orgId }) }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("./users-jit.js", () => ({ getDefaultOrgId: defaultOrg }));

const { provisionDefaultAgents } = await import("./provision-org-agents.js");
beforeEach(() => vi.clearAllMocks());

it("reads the default org's global agents and skills", async () => {
  await provisionDefaultAgents("org-new");
  expect(db.agent.findFirst).toHaveBeenCalledTimes(3);
  for (const [query] of db.agent.findFirst.mock.calls as unknown as Array<[{ where: object; include: { skills: { where: object }; tools: object } }]>) {
    expect(query.where).toMatchObject({ orgId: "org-default", scope: "global" });
    expect(query.include.skills.where).toEqual({ skill: { scope: "global" } });
    expect(query.include.tools).toEqual({ where: { tool: { org: "org-new" } } });
  }
  expect(db.agent.upsert).not.toHaveBeenCalled();
});

it.each([null, "org-new"])("copies nothing when the default org is %s", async (id) => {
  defaultOrg.mockResolvedValueOnce(id);
  await provisionDefaultAgents("org-new");
  expect(db.agent.findFirst).not.toHaveBeenCalled();
});

it("copies an agent's config, without the connectors and sandbox profile the new org doesn't have", async () => {
  const tools = { direct: ["acme__find", "find_invoice", "search", "github__search", "acmeplus__x"], subagents: ["acme", "github"] };
  db.tool.findMany.mockResolvedValueOnce([{ name: "find_invoice" }, { name: "search" }]).mockResolvedValueOnce([{ name: "search" }]);
  db.agent.findFirst.mockResolvedValueOnce({ slug: "ask-ai", config: { tools, model: "m", sandboxRepo: "xyne-spaces", sbxGitRepos: ["a"] }, skills: [], tools: [] });
  db.agent.upsert.mockResolvedValueOnce({ id: "agent-new", systemPrompt: "stored" });
  await provisionDefaultAgents("org-new");
  const { create } = db.agent.upsert.mock.calls[0]?.[0] as { create: { config: unknown } };
  expect(create.config).toEqual({ tools: { direct: ["search", "github__search", "acmeplus__x"], subagents: ["github"] }, model: "m" });
});
