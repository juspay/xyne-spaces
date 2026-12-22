import { beforeEach, describe, expect, it, vi } from "vitest";

const rows = vi.fn(async (_ids: string[], _userIds: string | string[]): Promise<Array<{ title: string | null }>> => []);
const fill = vi.fn(async (_args: Record<string, unknown>) => true);
vi.mock("../repositories/index.js", () => ({
  chatConversationMetaRepository: {
    forConversationsAnyAgent: (ids: string[], userIds: string | string[]) => rows(ids, userIds),
    metaAgentSlug: async () => "home-agent",
    fillTitleIfEmpty: (args: Record<string, unknown>) => fill(args),
  },
  chatMessageRepository: {},
}));

const { chatIsUntitled, recordSealedTitle } = await import("./chatTitleClient.js");
const chat = "chat-0b0c6a52-6f0f-4f39-9c5a-0d0f3a7c1e11";

beforeEach(() => vi.clearAllMocks());

describe("chatIsUntitled", () => {
  it("is true until the caller's row has a title, under any of their ids", async () => {
    expect(await chatIsUntitled(chat, ["u1", "u1-spaces"])).toBe(true);
    expect(rows).toHaveBeenCalledWith([chat], ["u1", "u1-spaces"]);
    rows.mockResolvedValueOnce([{ title: null }]);
    expect(await chatIsUntitled(chat, ["u1"])).toBe(true);
    rows.mockResolvedValueOnce([{ title: "Launch plan" }]);
    expect(await chatIsUntitled(chat, ["u1"])).toBe(false);
  });
});

describe("recordSealedTitle", () => {
  const marker = `⟦ref:r_${"a".repeat(24)}⟧`;

  it("fills an empty title on the chat's home agent's row", async () => {
    await recordSealedTitle({ conversationId: chat, agentSlug: "other", userId: "u1", orgId: "o1" }, marker);
    expect(fill).toHaveBeenCalledWith({ conversationId: chat, agentSlug: "home-agent", userId: "u1", orgId: "o1", title: marker });
  });

  it("doesn't fail the turn when the title can't be kept", async () => {
    fill.mockRejectedValueOnce(new Error("db down"));
    await expect(recordSealedTitle({ conversationId: chat, agentSlug: "a", userId: "u1", orgId: "o1" }, marker)).resolves.toBeUndefined();
  });
});
