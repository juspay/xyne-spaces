import { beforeEach, describe, expect, it, vi } from "vitest";

const spaces = {
  getConversationMeta: vi.fn(),
  listClawMessages: vi.fn(),
  getUsersByIds: vi.fn(),
  channelInfo: vi.fn(),
};
vi.mock("xyne-claw-shared/mcp/spaces-api/conversations", () => ({ getConversationMeta: spaces.getConversationMeta }));
vi.mock("xyne-claw-shared/mcp/spaces-api/messages", () => ({ listClawMessages: spaces.listClawMessages }));
vi.mock("xyne-claw-shared/mcp/spaces-api/users", () => ({ getUsersByIds: spaces.getUsersByIds }));
vi.mock("xyne-claw-shared/mcp/spaces-api/channels", () => ({ channelInfo: spaces.channelInfo }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

const { getSpacesPostTarget, spacesConversationExists, directMessageMemberIds, looksLikeMemberIdList } = await import("./spaces-post-target.js");

const auth = { token: "t", workspaceId: "ws" };

beforeEach(() => {
  spaces.getConversationMeta.mockReset().mockResolvedValue({ conversationId: "eed03881", channelId: "ch-general" });
  spaces.listClawMessages.mockReset().mockResolvedValue([{ content: "<p>Build agents</p>", senderId: "usr-samit" }]);
  spaces.getUsersByIds.mockReset().mockResolvedValue([{ name: "Samit Barai" }]);
  spaces.channelInfo.mockReset().mockResolvedValue([{ name: "general", scopeType: "DEFAULT" }]);
});

describe("getSpacesPostTarget", () => {
  it("resolves a thread's channel, author and opening post", async () => {
    await expect(getSpacesPostTarget({ conversationId: "eed03881" }, auth)).resolves.toEqual({
      channelName: "general",
      thread: { author: "Samit Barai", html: "<p>Build agents</p>" },
    });
    expect(spaces.channelInfo).toHaveBeenCalledWith(["ch-general"], auth);
  });

  it("names a channel target and returns null when the gateway fails", async () => {
    await expect(getSpacesPostTarget({ channelId: "ch-general" }, auth)).resolves.toEqual({ channelName: "general" });
    spaces.channelInfo.mockRejectedValue(new Error("Spaces API 500"));
    await expect(getSpacesPostTarget({ channelId: "ch-general" }, auth)).resolves.toBeNull();
  });
});

describe("spacesConversationExists", () => {
  it("is true for a found conversation, false for none, null on error", async () => {
    await expect(spacesConversationExists("eed03881", auth)).resolves.toBe(true);
    spaces.getConversationMeta.mockResolvedValueOnce(undefined);
    await expect(spacesConversationExists("missing", auth)).resolves.toBe(false);
    spaces.getConversationMeta.mockRejectedValueOnce(new Error("boom"));
    await expect(spacesConversationExists("x", auth)).resolves.toBeNull();
  });
});

describe("direct messages", () => {
  it("resolves the other members' names and never returns the id-list name", async () => {
    spaces.channelInfo.mockResolvedValue([{ name: "usr-anurag000000000,usr-venkat00000000", scopeType: "DM" }]);
    spaces.getUsersByIds.mockImplementation(async (ids: string[]) =>
      ids.map((id) => ({ name: id === "usr-venkat00000000" ? "Venkatesan S" : "Anurag Dwivedi" })),
    );
    await expect(getSpacesPostTarget({ channelId: "dm-1" }, auth, "usr-anurag000000000")).resolves.toEqual({
      channelName: null,
      directMessage: { with: ["Venkatesan S"] },
    });
  });

  it("recognises DMs by scope type or by an id-list name, and leaves normal channels alone", () => {
    expect(directMessageMemberIds({ name: "a1b2c3d4e5,f6g7h8i9j0", scopeType: "DEFAULT" })).toEqual(["a1b2c3d4e5", "f6g7h8i9j0"]);
    expect(directMessageMemberIds({ name: "Team chat", scopeType: "GROUP_DM" })).toEqual([]);
    expect(directMessageMemberIds({ name: "xyne-spaces", scopeType: "DEFAULT" })).toBeNull();
    expect(looksLikeMemberIdList("xyne-spaces")).toBe(false);
    expect(looksLikeMemberIdList("cmgjlq6rb003o3uq3p6siynu8,i2okgxo3r0px2trepfsq6f9b")).toBe(true);
  });
});
