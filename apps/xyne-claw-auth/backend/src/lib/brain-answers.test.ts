import { beforeEach, describe, expect, it, vi } from "vitest";

// Who reads a run's answer decides whether it may read the person's private Brain (brain-answers.ts).
const run = vi.hoisted(() => ({ row: null as null | Record<string, unknown>, channel: null as null | Record<string, unknown> }));
vi.mock("../db.js", () => ({ prisma: { agentRun: { findUnique: async () => run.row } } }));
vi.mock("./spaces-bot.js", () => ({ getAgentBotAuth: async () => ({ token: "t", botUserId: "bot", workspaceId: "w1" }) }));
vi.mock("xyne-claw-shared/mcp/spaces-api/channels", () => ({
  listChannels: async () => {
    if (!run.channel) throw new Error("Spaces is down");
    return { channels: [run.channel], hasMore: false };
  },
}));

const { answersOnlyItsPerson } = await import("./brain-answers.js");
const thread = { conversationId: "cmxwyehf6005c5sleyscp64l7", channelId: "ch1", agentId: "a1", agentSlug: "helper" };
const channel = (scopeType: string, ...users: string[]) => ({ id: "ch1", scopeType, members: users.map((userId) => ({ userId })) });
const allowed = (context: Record<string, unknown> | null) => answersOnlyItsPerson("s1", context as never);

describe("answersOnlyItsPerson", () => {
  beforeEach(() => {
    run.row = { agentSlug: "helper", conversationId: thread.conversationId, channelId: "ch1" };
    run.channel = channel("DM", "bot", "me");
  });

  it("allows a chat with Claw, the Brain agent, and the person's own DM with the agent", async () => {
    expect(await allowed({ ...thread, conversationId: "chat-3f0c1f5e-0d0a-4b52-9f0e-2f6a4c1b7d11" })).toBe(true);
    expect(await allowed({ ...thread, agentSlug: "brain-builder" })).toBe(true);
    expect(await allowed(thread)).toBe(true);
  });

  it("refuses wherever someone else reads the answer, or that can't be told", async () => {
    for (const shared of [channel("DEFAULT", "bot", "me"), channel("GROUP_DM", "bot", "me", "you"), channel("DM", "me", "you"), channel("DM", "bot", "me", "you"), null]) {
      run.channel = shared;
      expect(await allowed(thread)).toBe(false);
    }
    run.channel = channel("DM", "bot", "me");
    expect(await allowed({ ...thread, isAutomation: true })).toBe(false);
    expect(await allowed({ ...thread, resultForwardUrl: "https://example.com" })).toBe(false);
    expect(await allowed(null)).toBe(false);
  });
});
