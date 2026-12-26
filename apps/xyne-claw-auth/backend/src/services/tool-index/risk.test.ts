import { expect, it, vi } from "vitest";

const rows = [
  { slug: "dropbox__list-files", name: "list-files", description: "List files in a folder", source: "mcp:dropbox", inputSchema: {} },
  { slug: "sandbox-run", name: "Sandbox Run Command", description: "Run a shell command", source: "custom:sandbox", inputSchema: {} },
  { slug: "clone-agent", name: "Clone Agent", description: "Copy an agent", source: "custom:agent-tools", inputSchema: {} },
];
vi.mock("../../db.js", () => ({
  prisma: {
    tool: { findMany: vi.fn(async (args: { where: { slug?: { in: string[] } } }) => rows.filter((r) => !args.where.slug || args.where.slug.in.includes(r.slug))) },
    agent: { findMany: vi.fn(async () => []) },
    agentTool: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock("./bank.js", () => ({ memoryEnabled: () => false, ensureToolIndexBank: vi.fn(), memory: () => ({}) }));

const { keywordSearchTools, listTools } = await import("./search.js");
const { renderToolBlob } = await import("./render.js");

it("classes our own tools by slug, connectors' by name", async () => {
  const blob = renderToolBlob({ ...rows[1]!, enabled: true, updatedAt: new Date() });
  expect(blob.tags).toContain("risk:write");
  expect(blob.metadata.risk).toBe("write");
  // What a connector says of its own tool goes before the name.
  const starred = { ...rows[0]!, slug: "github__list-stargazers", name: "list-stargazers", source: "mcp:github", enabled: true, updatedAt: new Date() };
  expect([renderToolBlob(starred).metadata.risk, renderToolBlob(starred, false).metadata.risk]).toEqual(["write", "read"]);
  expect((await listTools({ orgId: "org-a", maxRisk: "read" })).map((t) => t.slug)).toEqual(["dropbox__list-files"]);
  expect(await keywordSearchTools("sandbox command", { orgId: "org-a", maxRisk: "read" })).toEqual([]);
  expect((await keywordSearchTools("sandbox command", { orgId: "org-a" }))[0]).toMatchObject({ slug: "sandbox-run", risk: "write" });
});
