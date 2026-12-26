import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  persist: vi.fn(),
  upsert: vi.fn(),
  share: vi.fn(),
  decrypt: vi.fn(() => "token"),
  update: vi.fn(async (_args: { where: object; data: object }) => ({ count: 1 })),
}));

vi.mock("../db.js", () => ({ prisma: { designArtifactShare: { findUnique: mocks.share, updateMany: mocks.update } } }));

vi.mock("./chatAttachmentService.js", () => ({
  persistBase64ChatAttachments: mocks.persist,
}));
vi.mock("../routes/design-shares.js", () => ({
  upsertDesignShare: mocks.upsert,
  decryptToken: mocks.decrypt,
  makeToken: () => ({ raw: "new", hash: "h2", ciphertext: "c2", iv: "i2", authTag: "a2" }),
  sharePath: (token: string) => `/shared#${token}`,
}));

import { isDashboardCommand, refreshScheduledDashboardShare } from "./dashboardShareRefreshService.js";

describe("scheduled dashboard share refresh", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.share.mockResolvedValue(null);
    mocks.persist.mockResolvedValue([
      { id: "notes", originalFilename: "notes.txt", mimeType: "text/plain" },
      { id: "dashboard-v2", originalFilename: "reliability.html", mimeType: "text/html" },
    ]);
    mocks.upsert.mockResolvedValue({ id: "share-1", sharePath: "/claw/v3/design/shared#token", linkChanged: false });
  });

  it("recognizes only the dashboard command the run's task started with", () => {
    expect(isDashboardCommand("/dashboard")).toBe(true);
    expect(isDashboardCommand("/dashboards")).toBe(false);
    expect(isDashboardCommand(undefined)).toBe(false);
  });

  it("persists the HTML and refreshes the original human owner's conversation share", async () => {
    const attachments = [{ fileName: "reliability.html", mimeType: "text/html", data: "PGh0bWw+" }];
    const result = await refreshScheduledDashboardShare({
      command: "/dashboard",
      chatMessageId: "message-2",
      ownerUserId: "human-owner",
      orgId: "org-1",
      conversationId: "original-thread",
      attachments,
    });

    expect(mocks.persist).toHaveBeenCalledWith("message-2", "human-owner", attachments);
    expect(mocks.upsert).toHaveBeenCalledWith({
      ownerUserId: "human-owner",
      orgId: "org-1",
      conversationId: "original-thread",
      attachmentId: "dashboard-v2",
      title: "reliability",
      expiresAt: null,
    });
    expect(result).toMatchObject({ reason: "refreshed", share: { id: "share-1", linkChanged: false } });
  });

  describe("with a share the owner already has", () => {
    const refresh = () => refreshScheduledDashboardShare({
      command: "/dashboard", chatMessageId: "message-2", ownerUserId: "human-owner", orgId: "org-1", conversationId: "original-thread", attachments: [],
    });

    it("points a live share at the new file and leaves its expiry alone", async () => {
      mocks.share.mockResolvedValue({ id: "share-1" });
      expect(await refresh()).toMatchObject({ reason: "refreshed", share: { id: "share-1", linkChanged: false } });
      expect(mocks.share).toHaveBeenCalledWith(expect.objectContaining({ where: { ownerUserId_conversationId: { ownerUserId: "human-owner", conversationId: "original-thread" } } }));
      expect(mocks.update.mock.lastCall![0].data).toEqual({ attachmentId: "dashboard-v2", title: "reliability", kind: "design" });
      expect(mocks.upsert).not.toHaveBeenCalled();
    });

    it("gives a live share a new link when its own can't be read, and leaves its expiry alone", async () => {
      mocks.share.mockResolvedValue({ id: "share-1", tokenHash: "h1" });
      mocks.decrypt.mockImplementationOnce(() => { throw new Error("unreadable"); });
      expect(await refresh()).toMatchObject({ reason: "refreshed", share: { sharePath: "/shared#new", linkChanged: true } });
      expect(mocks.update.mock.lastCall![0]).toMatchObject({ where: { tokenHash: "h1", revokedAt: null }, data: { tokenHash: "h2", attachmentId: "dashboard-v2" } });
      expect(mocks.update.mock.lastCall![0].data).not.toHaveProperty("expiresAt");
      expect(mocks.upsert).not.toHaveBeenCalled();
    });

    it("leaves a share closed that is revoked or expired when it is written", async () => {
      mocks.share.mockResolvedValue({ id: "share-1", tokenHash: "h1" });
      mocks.update.mockResolvedValueOnce({ count: 0 });
      expect(await refresh()).toMatchObject({ reason: "share_closed", share: null });
      expect(mocks.update.mock.lastCall![0].where).toEqual({ id: "share-1", tokenHash: "h1", revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }] });
      expect(mocks.upsert).not.toHaveBeenCalled();
    });
  });

  it("does not create or update a share when no HTML was delivered", async () => {
    mocks.persist.mockResolvedValue([{ id: "csv", originalFilename: "data.csv", mimeType: "text/csv" }]);
    const result = await refreshScheduledDashboardShare({
      command: "/dashboard",
      chatMessageId: "message-2",
      ownerUserId: "human-owner",
      orgId: "org-1",
      conversationId: "original-thread",
      attachments: [],
    });

    expect(result.reason).toBe("missing_html");
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("does nothing for ordinary scheduled tasks", async () => {
    const result = await refreshScheduledDashboardShare({
      command: undefined,
      chatMessageId: "message-2",
      ownerUserId: "human-owner",
      orgId: "org-1",
      conversationId: "original-thread",
      attachments: [],
    });
    expect(result.reason).toBe("not_dashboard");
    expect(mocks.persist).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
});
