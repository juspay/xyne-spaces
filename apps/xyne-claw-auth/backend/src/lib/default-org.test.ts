import { describe, expect, it } from "vitest";
import { LEGACY_DEFAULT_ORG_NAME, renameLegacyDefaultOrg, type OrgStore } from "./default-org.js";

function fakeDb(names: string[]): { db: OrgStore; names: string[] } {
  const organization = {
    findUnique: async ({ where }: { where: { name: string } }) => (names.includes(where.name) ? { id: where.name } : null),
    updateMany: async ({ where, data }: { where: { name: string }; data: { name: string } }) => {
      const i = names.indexOf(where.name);
      if (i === -1) return { count: 0 };
      names[i] = data.name;
      return { count: 1 };
    },
  };
  return { db: { organization }, names };
}

describe("renameLegacyDefaultOrg", () => {
  it("renames the existing Juspay org to the stack's name", async () => {
    const { db, names } = fakeDb([LEGACY_DEFAULT_ORG_NAME]);
    expect(await renameLegacyDefaultOrg(db, "Subscribili")).toBe(true);
    expect(names).toEqual(["Subscribili"]);
  });

  it("does nothing when the name is unchanged", async () => {
    const { db, names } = fakeDb([LEGACY_DEFAULT_ORG_NAME]);
    expect(await renameLegacyDefaultOrg(db, LEGACY_DEFAULT_ORG_NAME)).toBe(false);
    expect(names).toEqual([LEGACY_DEFAULT_ORG_NAME]);
  });

  it("does nothing once an org already has the new name", async () => {
    const { db, names } = fakeDb([LEGACY_DEFAULT_ORG_NAME, "Subscribili"]);
    expect(await renameLegacyDefaultOrg(db, "Subscribili")).toBe(false);
    expect(names).toEqual([LEGACY_DEFAULT_ORG_NAME, "Subscribili"]);
  });

  it("does nothing on a fresh database", async () => {
    const { db, names } = fakeDb([]);
    expect(await renameLegacyDefaultOrg(db, "Subscribili")).toBe(false);
    expect(names).toEqual([]);
  });
});
