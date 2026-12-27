import { expect, it, vi } from "vitest";

const custom = [{ type: "org-b-crm", orgId: "org-b" }];
vi.mock("../db.js", () => ({
  prisma: { mcpServer: { findMany: vi.fn(async ({ where }: { where: { custom: { orgId: string } } }) => custom.filter((s) => s.orgId === where.custom.orgId)) } },
}));

const { visibleToolsWhere } = await import("./connector-visibility.js");

it("an org sees the tools of built-in connectors and of its own custom ones", async () => {
  const connectorSources = async (orgId: string | null) => (await visibleToolsWhere(orgId)).AND[0]!.OR[1]!.source!.in;
  expect(await connectorSources("org-b")).toEqual(expect.arrayContaining(["mcp:github", "mcp:org-b-crm"]));
  for (const orgId of ["org-a", null]) {
    expect(await connectorSources(orgId)).toContain("mcp:github");
    expect(await connectorSources(orgId)).not.toContain("mcp:org-b-crm");
  }
});
