import { expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ rows: [] as Array<{ slug: string; source: string }>, unindexed: [] as string[] }));
vi.mock("./logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("./db.js", () => ({
  prisma: {
    tool: {
      findMany: async ({ where }: { where: { source: string } }) => m.rows.filter((r) => r.source === where.source),
      deleteMany: async ({ where }: { where: { source: string } }) => void (m.rows = m.rows.filter((r) => r.source !== where.source)),
    },
  },
}));
vi.mock("./services/tool-index/index.js", () => ({ removeToolFromIndexBestEffort: (slug: string) => m.unindexed.push(slug), syncToolsToIndexBestEffort: vi.fn() }));

const { removeServerTools } = await import("./tool-sync.js");

it("drops one connector's tools from the catalog and the search index", async () => {
  m.rows = [{ slug: "acme__a", source: "mcp:acme" }, { slug: "acme__b", source: "mcp:acme" }, { slug: "acme-crm__a", source: "mcp:acme-crm" }];
  await removeServerTools("acme");
  expect(m.rows.map((r) => r.slug)).toEqual(["acme-crm__a"]);
  expect(m.unindexed).toEqual(["acme__a", "acme__b"]);
});
