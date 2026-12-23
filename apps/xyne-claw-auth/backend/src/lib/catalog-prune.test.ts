import { describe, expect, it, vi } from "vitest";

vi.mock("../db.js", () => ({
  prisma: {
    mcpServer: {
      findUnique: vi.fn(async ({ where }: { where: { type: string } }) =>
        ({ "custom:acme": { custom: { orgId: "org-1" } }, github: { custom: null } } as Record<string, unknown>)[where.type] ?? null),
    },
  },
}));
vi.mock("../middleware/agent-acl.js", () => ({ isOrgAdmin: vi.fn(async (userId: string, orgId: string) => userId === "admin" && orgId === "org-1") }));

const { mayPruneCatalog } = await import("./catalog-prune.js");
const person = (userId: string, orgId = "org-1") => ({ kind: "user" as const, userId, ids: [userId], orgId });

describe("mayPruneCatalog", () => {
  it("only an org admin, for their own org's custom connector", async () => {
    expect(await mayPruneCatalog(person("admin"), "custom:acme")).toBe(true);
    // An editor of an agent who isn't an org admin, a built-in connector, another org's admin, no person.
    expect(await mayPruneCatalog(person("editor"), "custom:acme")).toBe(false);
    expect(await mayPruneCatalog(person("admin"), "github")).toBe(false);
    expect(await mayPruneCatalog(person("admin", "org-2"), "custom:acme")).toBe(false);
    expect(await mayPruneCatalog({ kind: "service", name: "xyne-claw" }, "custom:acme")).toBe(false);
    expect(await mayPruneCatalog(undefined, "custom:acme")).toBe(false);
  });
});
