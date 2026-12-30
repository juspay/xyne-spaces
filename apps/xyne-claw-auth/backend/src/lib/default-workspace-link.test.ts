import { beforeEach, describe, expect, it, vi } from "vitest";
import { linkDefaultWorkspace } from "./default-workspace-link.js";

const org = { id: "org-a", name: "A" };
const links = new Map<string, { orgId: string }>();
const upsert = vi.fn(async ({ where, create, update }: { where: { surfaceType_surfaceTenantId: { surfaceTenantId: string } }; create: { orgId: string }; update: { orgId?: string } }) => {
  const id = where.surfaceType_surfaceTenantId.surfaceTenantId;
  links.set(id, { ...(links.get(id) ?? create), ...update });
  return links.get(id)!;
});
const db = { surfaceTenantLink: { upsert } } as never;

beforeEach(() => {
  links.clear();
  links.set("ws-b", { orgId: "org-b" });
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("linkDefaultWorkspace", () => {
  it.each([undefined, "", "  "])("changes no link without a workspace id (%j)", async (id) => {
    await linkDefaultWorkspace(db, org, id);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("links the named workspace, again on a second seed", async () => {
    await linkDefaultWorkspace(db, org, " ws-a ");
    expect(links.get("ws-a")).toMatchObject({ orgId: "org-a" });
    await linkDefaultWorkspace(db, org, "ws-a");
    expect(links.get("ws-a")).toMatchObject({ orgId: "org-a" });
  });

  it("leaves a workspace linked to another org there", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await linkDefaultWorkspace(db, org, "ws-b");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("stays linked to another org"));
    expect(links.get("ws-b")).toEqual({ orgId: "org-b" });
  });
});
