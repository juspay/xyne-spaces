import { beforeEach, describe, expect, it, vi } from "vitest";

const getConversationMeta = vi.fn();
vi.mock("xyne-claw-shared/mcp/spaces-api/conversations", () => ({ getConversationMeta }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

const { spacesConversationExists, looksLikeMemberIdList } = await import("./spaces-post-target.js");

const auth = { token: "t", workspaceId: "ws" };

beforeEach(() => {
  getConversationMeta.mockReset().mockResolvedValue({ conversationId: "eed03881", channelId: "ch-general" });
});

describe("spacesConversationExists", () => {
  it("is true for a found conversation, false for none, null on error", async () => {
    await expect(spacesConversationExists("eed03881", auth)).resolves.toBe(true);
    getConversationMeta.mockResolvedValueOnce(undefined);
    await expect(spacesConversationExists("missing", auth)).resolves.toBe(false);
    getConversationMeta.mockRejectedValueOnce(new Error("boom"));
    await expect(spacesConversationExists("x", auth)).resolves.toBeNull();
  });
});

it("recognises an id-list channel name", () => {
  expect(looksLikeMemberIdList("xyne-spaces")).toBe(false);
  expect(looksLikeMemberIdList("cmgjlq6rb003o3uq3p6siynu8,i2okgxo3r0px2trepfsq6f9b")).toBe(true);
});
