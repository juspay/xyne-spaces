import { beforeEach, describe, expect, it, vi } from "vitest";

const plane = vi.hoisted(() => ({ copy: vi.fn() }));
const rows = vi.hoisted(() => ({ find: vi.fn(), write: vi.fn() }));
vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({}) } }));
vi.mock("./data-plane.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./data-plane.js")>()),
  copyCredential: plane.copy,
}));
vi.mock("../repositories/index.js", () => ({ sharedProviderCredentialRepository: { findById: rows.find } }));
vi.mock("./model-credential-rows.js", () => ({ writeSealed: rows.write, snapshotKey: vi.fn(), restoreKey: vi.fn() }));

const { copyToShared } = await import("./model-credential-flows.js");

const actor = { orgId: "org-1", userId: "u1" };
const from = { org: "org-1", user: "agent", agent: "agent-5", path: "creds/agent/claude" };
const row = { id: "sh-1", orgId: "org-1", ownerUserId: "u1" };
const approval = { challenge: "Y2g", assertion: { id: "aWQ", clientDataJSON: "Y2Q", authenticatorData: "YWQ", signature: "c2ln" } };
const share = { status: "approve", sharedId: "sh-1", share: { from: "creds/agent/claude", fromAgent: "agent-5", to: "creds/shared/sh-1" } };

beforeEach(() => {
  plane.copy.mockReset().mockResolvedValue({ ciphertext: "ct", facts: {} });
  rows.find.mockReset().mockResolvedValue(row);
  rows.write.mockReset().mockResolvedValue(true);
});

describe("copyToShared", () => {
  it("makes the shared row and says what the passkey approves, copying nothing yet", async () => {
    expect(await copyToShared({ actor, from, create: async () => row })).toEqual(share);
    expect(plane.copy).not.toHaveBeenCalled();
  });

  it("asks again when what came back is not a passkey's approval", async () => {
    for (const other of ["dev1.body.sig", {}, { challenge: "Y2g" }]) {
      expect(await copyToShared({ actor, from, sharedId: "sh-1", approval: other, create: async () => row })).toEqual(share);
    }
    expect(plane.copy).not.toHaveBeenCalled();
  });

  it("relays the approval to the data plane with the copy, and stores what it sealed", async () => {
    expect(await copyToShared({ actor, from, sharedId: "sh-1", approval, create: async () => row })).toEqual({ status: "copied", sharedId: "sh-1" });
    const to = { org: "org-1", user: "u1", path: "creds/shared/sh-1" };
    expect(plane.copy).toHaveBeenCalledWith(actor, from, to, approval);
    expect(rows.write).toHaveBeenCalledWith(to, { ciphertext: "ct", facts: {} });
  });

  it("fills only a shared row the person owns", async () => {
    rows.find.mockResolvedValue({ ...row, ownerUserId: "u2" });
    await expect(copyToShared({ actor, from, sharedId: "sh-1", approval, create: async () => row })).rejects.toMatchObject({ status: 403 });
    expect(plane.copy).not.toHaveBeenCalled();
  });
});
