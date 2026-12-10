import { beforeEach, describe, expect, it, vi } from "vitest";

process.env["ENCRYPTION_KEY"] = "00".repeat(32);
vi.mock("../config.js", () => ({ CONFIG: { clawEncryptionUrl: "http://vault.local" } }));
vi.mock("../db.js", () => ({
  prisma: { chatMessage: { findMany: vi.fn(async () => [{ agentSlug: "ask-ai" }, { agentSlug: "writer" }]) } },
}));
vi.mock("../repositories/agentRepository.js", () => ({
  agentRepository: { findBySlugVisibleTo: vi.fn(async (slug: string) => (slug === "gone" ? null : { id: `agent-${slug}`, orgId: "org-1" })) },
}));
const minted: unknown[] = [];
vi.mock("./encryption-scope-token.js", () => ({
  ENCRYPTION_SCOPE_TOKEN_HEADER: "x-claw-scope-token",
  runEncryptionScopeToken: (scope: unknown) => (minted.push(scope), "scope-jwt"),
}));
vi.mock("./service-assertion.js", () => ({ serviceAuthHeaders: () => ({ "x-service-assertion": "assertion" }) }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

describe("shredConversation", () => {
  beforeEach(() => {
    minted.length = 0;
  });

  it("deletes the conversation's key for each agent that answered in it, under that agent's scope", async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string> });
      return new Response("{}", { status: 200 });
    }));
    const { conversationAgents, shredConversation } = await import("./vault-shred.js");
    const agents = await conversationAgents(["u1"], "chat-1");
    await shredConversation("u1", "org-1", "chat-1", [...agents, "gone"]);
    expect(calls.map((c) => c.url)).toEqual(["http://vault.local/v1/shred", "http://vault.local/v1/shred"]);
    expect(calls[0]!.headers["x-claw-scope-token"]).toBe("scope-jwt");
    expect(minted).toEqual([
      expect.objectContaining({ orgId: "org-1", userId: "u1", agentId: "agent-ask-ai", conversationId: "chat-1" }),
      expect.objectContaining({ agentId: "agent-writer", conversationId: "chat-1" }),
    ]);
  });
});
