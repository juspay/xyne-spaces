import { beforeEach, describe, expect, it, vi } from "vitest";

const shredKey = vi.hoisted(() => vi.fn());
vi.mock("./data-plane.js", () => ({ shredKey }));
vi.mock("../db.js", () => ({
  prisma: { chatMessage: { findMany: vi.fn(async () => [{ agentSlug: "ask-ai" }, { agentSlug: "writer" }]) } },
}));
const findBySlug = vi.hoisted(() => vi.fn());
const warn = vi.hoisted(() => vi.fn());
vi.mock("../logger.js", () => ({ createLogger: () => ({ warn }) }));
vi.mock("../repositories/agentRepository.js", () => ({ agentRepository: { findBySlug } }));
const minted: unknown[] = [];
vi.mock("./encryption-scope-token.js", () => ({
  ENCRYPTION_SCOPE_TOKEN_HEADER: "x-claw-scope-token",
  runEncryptionScopeToken: (scope: unknown) => (minted.push(scope), "scope-jwt"),
}));
describe("shredConversation", () => {
  beforeEach(() => {
    minted.length = 0;
    shredKey.mockReset();
    warn.mockClear();
    findBySlug.mockReset().mockImplementation(async (slug: string) => ({ id: `agent-${slug}`, orgId: "org-1" }));
  });

  it.each([
    ["no longer shared", { enabled: true, ownerUserId: "other", sharedWith: [] }],
    ["disabled", { enabled: false }],
  ] as const)("shreds the owner's key when the agent is %s", async (_, state) => {
    const { shredConversation } = await import("./vault-shred.js");
    findBySlug.mockResolvedValueOnce({ id: "agent-1", orgId: "org-1", ...state });
    await shredConversation("u1", "org-1", "chat-1", ["writer"], "proof");
    expect(findBySlug).toHaveBeenCalledWith("writer", "org-1");
    expect(minted).toEqual([expect.objectContaining({ orgId: "org-1", userId: "u1", agentId: "agent-1", conversationId: "chat-1" })]);
    expect(shredKey).toHaveBeenCalledWith("scope-jwt", "proof");
  });

  it("logs a missing agent and shreds the remaining keys", async () => {
    const { shredConversation } = await import("./vault-shred.js");
    findBySlug.mockResolvedValueOnce(null);
    await shredConversation("u1", "org-1", "chat-1", ["gone", "writer"], "proof");
    expect(warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ slug: "gone" }));
    expect(minted).toEqual([expect.objectContaining({ agentId: "agent-writer" })]);
    expect(shredKey).toHaveBeenCalledTimes(1);
  });

  it("stops when the vault refuses a shred", async () => {
    const { shredConversation } = await import("./vault-shred.js");
    shredKey.mockRejectedValueOnce(new Error("Refused"));
    await expect(shredConversation("u1", "org-1", "chat-1", ["writer", "ask-ai"], "proof")).rejects.toThrow("Refused");
    expect(shredKey).toHaveBeenCalledTimes(1);
  });

  it("reports a partial deletion and retries all agents with a fresh proof", async () => {
    const { shredConversation } = await import("./vault-shred.js");
    const remove = (proof: string) => shredConversation("u1", "org-1", "chat-1", ["ask-ai", "writer"], proof);
    shredKey.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Unavailable"));
    await expect(remove("first")).rejects.toThrow("Unavailable");
    await remove("retry");
    expect(shredKey.mock.calls.map((call) => call[1])).toEqual(["first", "first", "retry", "retry"]);
  });

  it("deletes the conversation's key for each agent that answered in it, under that agent's scope", async () => {
    const { conversationAgents, shredConversation } = await import("./vault-shred.js");
    const agents = await conversationAgents(["u1", "alias"], "chat-1");
    await shredConversation("u1", "org-1", "chat-1", agents, "proof");
    expect(shredKey.mock.calls).toEqual([["scope-jwt", "proof"], ["scope-jwt", "proof"]]);
    expect(minted).toEqual([
      expect.objectContaining({ orgId: "org-1", userId: "u1", agentId: "agent-ask-ai", conversationId: "chat-1" }),
      expect.objectContaining({ agentId: "agent-writer", conversationId: "chat-1" }),
    ]);
  });
});
