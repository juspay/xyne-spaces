import { beforeEach, describe, expect, it, vi } from "vitest";

const rows = vi.fn(async (_ids: string[], _userIds: string | string[]): Promise<Array<{ agentSlug: string; title: string | null }>> => []);
const fill = vi.fn(async (_args: Record<string, unknown>) => true);
const find = vi.fn(async (_key: Record<string, unknown>): Promise<{ title: string | null } | null> => null);
const sealedTitleOf = vi.fn(async (_sessionId: string): Promise<string | undefined> => undefined);
const forConversation = vi.fn(async () => []);
vi.mock("../repositories/index.js", () => ({
  chatConversationMetaRepository: {
    find: (key: Record<string, unknown>) => find(key),
    forConversationsAnyAgent: (ids: string[], userIds: string | string[]) => rows(ids, userIds),
    metaAgentSlug: async (id: string, slug: string) => (id.startsWith("chat-") ? "home-agent" : slug),
    fillTitleIfEmpty: (args: Record<string, unknown>) => fill(args),
  },
  chatMessageRepository: { forConversation: () => forConversation() },
}));
vi.mock("../lib/data-plane.js", () => ({ sealedTitleOf: (sessionId: string) => sealedTitleOf(sessionId) }));

const { sealedTurnNamesChat, maybeGenerateConversationTitle } = await import("./chatTitleClient.js");
const uuid = "0b0c6a52-6f0f-4f39-9c5a-0d0f3a7c1e11";
const chat = `chat-${uuid}`;
const names = (conversationId: string, agentSlug: string, userIds: string[], command?: string) => sealedTurnNamesChat({ conversationId, agentSlug, userIds, command });

beforeEach(() => vi.clearAllMocks());

describe("sealedTurnNamesChat", () => {
  it("is true until the chat's row has a title, under any of the caller's ids", async () => {
    expect(await names(chat, "home-agent", ["u1", "u1-spaces"])).toBe(true);
    expect(rows).toHaveBeenCalledWith([chat], ["u1", "u1-spaces"]);
    rows.mockResolvedValueOnce([{ agentSlug: "home-agent", title: null }]);
    expect(await names(chat, "home-agent", ["u1"])).toBe(true);
    rows.mockResolvedValueOnce([{ agentSlug: "home-agent", title: "Launch plan" }]);
    expect(await names(chat, "home-agent", ["u1"])).toBe(false);
  });

  it("asks for each agent of a Spaces thread", async () => {
    rows.mockResolvedValue([{ agentSlug: "agent-a", title: "Launch plan" }]);
    expect(await names(uuid, "agent-a", ["u1"])).toBe(false);
    expect(await names(uuid, "agent-b", ["u1"])).toBe(true);
    rows.mockResolvedValue([]);
  });

  it("is false for an agent the chat switched to: the title stays with its home agent", async () => {
    expect(await names(chat, "other", ["u1"])).toBe(false);
  });

  it("is false for a command that says nothing to name the chat by", async () => {
    for (const command of ["/stop", "/cancel", "/clear", "/compact"]) expect(await names(chat, "home-agent", ["u1"], command)).toBe(false);
    expect(await names(chat, "home-agent", ["u1"], "/goal")).toBe(true);
  });

  it("is false for a conversation that gets no title, and true when the title can't be read", async () => {
    expect(await names(`scheduled_${uuid}`, "agent-a", ["u1"])).toBe(false);
    rows.mockRejectedValueOnce(new Error("db down"));
    expect(await names(chat, "home-agent", ["u1"])).toBe(true);
  });
});

describe("a run's sealed title", () => {
  const marker = `⟦ref:r_${"a".repeat(24)}⟧`;
  const done = { conversationId: chat, agentSlug: "other", userId: "u1", orgId: "o1", sessionId: "s1" };

  it("is kept on the chat's home agent's row", async () => {
    sealedTitleOf.mockResolvedValueOnce(marker);
    await maybeGenerateConversationTitle(done);
    expect(sealedTitleOf).toHaveBeenCalledWith("s1");
    expect(fill).toHaveBeenCalledWith({ conversationId: chat, agentSlug: "home-agent", userId: "u1", orgId: "o1", title: marker });
    expect(forConversation).not.toHaveBeenCalled();
  });

  it("is kept when the run was stopped or failed; with none, such a run isn't named", async () => {
    sealedTitleOf.mockResolvedValueOnce(marker);
    await maybeGenerateConversationTitle({ ...done, unfinished: true });
    expect(fill).toHaveBeenCalledWith(expect.objectContaining({ title: marker }));
    await maybeGenerateConversationTitle({ ...done, unfinished: true });
    expect(fill).toHaveBeenCalledTimes(1);
    expect(forConversation).not.toHaveBeenCalled();
  });

  it("leaves a title the chat has, and a run that asked for none", async () => {
    find.mockResolvedValueOnce({ title: "Launch plan" });
    sealedTitleOf.mockResolvedValue(marker);
    await maybeGenerateConversationTitle(done);
    sealedTitleOf.mockResolvedValue(undefined);
    await maybeGenerateConversationTitle(done);
    expect(fill).not.toHaveBeenCalled();
  });
});
