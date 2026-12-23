import { beforeEach, describe, expect, it, vi } from "vitest";

const findFirst = vi.hoisted(() => vi.fn());
const deleteMany = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => ({ prisma: { userSurfaceIdentity: { findFirst }, sandboxRepoConfigRequest: { deleteMany } } }));

const { sandboxRepoConfigRequestRepository } = await import("./sandboxRepoConfigRequestRepository.js");

describe("isWorkspaceMember", () => {
  beforeEach(() => findFirst.mockReset());

  it("is the person's active Spaces identity in exactly that workspace", async () => {
    findFirst.mockResolvedValueOnce({ id: "identity-1" });
    expect(await sandboxRepoConfigRequestRepository.isWorkspaceMember("ws_1", "user-1")).toBe(true);
    expect(findFirst).toHaveBeenCalledWith({ where: { surfaceId: "spaces", surfaceWorkspaceId: "ws_1", userId: "user-1", status: "ACTIVE" }, select: { id: true } });
  });

  it("is false when there is none: never a member, or no longer an active one", async () => {
    findFirst.mockResolvedValueOnce(null);
    expect(await sandboxRepoConfigRequestRepository.isWorkspaceMember("ws_1", "user-2")).toBe(false);
  });
});

describe("discard", () => {
  beforeEach(() => deleteMany.mockReset());

  it("deletes the org's waiting request with that id and no other", async () => {
    deleteMany.mockResolvedValueOnce({ count: 1 });
    expect(await sandboxRepoConfigRequestRepository.discard("org-1", "req-1")).toBe(true);
    expect(deleteMany).toHaveBeenCalledWith({ where: { id: "req-1", orgId: "org-1", status: "pending" } });
  });

  it("is false when there was none: rejected meanwhile, or another org's", async () => {
    deleteMany.mockResolvedValueOnce({ count: 0 });
    expect(await sandboxRepoConfigRequestRepository.discard("org-2", "req-1")).toBe(false);
  });
});
