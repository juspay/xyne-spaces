import { beforeEach, describe, expect, it, vi } from "vitest";

const findFirst = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => ({ prisma: { userSurfaceIdentity: { findFirst } } }));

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
