/**
 * What counts as a person's chat: `chat-` conversations and real Spaces threads (cuid or UUID ids)
 * only. The chat list, the conversation policy, and the Claw web UI's run links (the runs lists'
 * `opensInChat`, withChatLink) all use this rule.
 */
import { describe, expect, it } from "vitest";
import { agentRunConversationId } from "./agent-owned-run.js";
import { conversationKind, isChatConversation, isSpacesThreadId, proactivityConversationId, withChatLink } from "./conversation-kind.js";

const CHATS = [
  "chat-6f1c2a9e-7b1d-4c8a-9e2f-0a1b2c3d4e5f",
  "chat-6f1c2a9e-7b1d-4c8a-9e2f-0a1b2c3d4e5f__branch__m1",
  "clx2v3b4n0000abcdefghijkl", // a Spaces cuid
  "7d9f1e2a-3b4c-4d5e-8f6a-1b2c3d4e5f6a", // a Spaces uuid
];
const NOT_CHATS = [
  "daily_brief_u1_2026-12-21",
  "whatsapp-919999999999",
  "slack-T1-C1",
  "eval-run-1",
  "desk-canvas-cv1",
  "desk-123",
  "awaken_x",
  "app_x_1_default",
  "a2a_s1",
  "scheduled_job-1_1",
  "automation-0f3c",
  "agent-0f3c",
  "thread-1",
  "conv-1",
  "Clx2v3b4n0000abcdefghijkl",
  "",
];

describe("isChatConversation", () => {
  it("allows chats and Spaces threads only", () => {
    for (const id of CHATS) expect(isChatConversation(id)).toBe(true);
    for (const id of NOT_CHATS) expect(isChatConversation(id)).toBe(false);
    expect(isChatConversation(null)).toBe(false);
  });

  it("knows a Spaces thread by the ids Spaces mints", () => {
    expect(isSpacesThreadId(CHATS[2])).toBe(true);
    expect(isSpacesThreadId(CHATS[3])).toBe(true);
    expect(isSpacesThreadId(CHATS[0])).toBe(false);
  });
});

describe("withChatLink: the Claw web UI's run links", () => {
  it("says a run opens in the chat page for chats and Spaces threads only", () => {
    for (const id of CHATS) expect(withChatLink({ conversationId: id }).opensInChat).toBe(true);
    for (const id of [...NOT_CHATS, null]) expect(withChatLink({ conversationId: id }).opensInChat).toBe(false);
    expect(withChatLink({ conversationId: CHATS[0]!, agentSlug: "helper" })).toEqual({ conversationId: CHATS[0], agentSlug: "helper", opensInChat: true });
  });
});

describe("conversationKind", () => {
  it("reads the kind from the id's form; a Spaces thread by the ids Spaces mints, anything else other", () => {
    expect(conversationKind("chat-1")).toBe("direct");
    expect(conversationKind("app_x_1_default")).toBe("app");
    expect(conversationKind("a2a_s1")).toBe("a2a");
    expect(conversationKind("scheduled_job-1_1")).toBe("scheduled");
    expect(conversationKind("automation-0f3c")).toBe("automation");
    expect(conversationKind("proactivity_ep1_helper")).toBe("automation");
    expect(conversationKind("agent-0f3c")).toBe("agent");
    expect(conversationKind(CHATS[2]!)).toBe("thread");
    for (const id of ["daily_brief_u1", "desk-canvas-cv1", "thread-1", "conv-1"]) expect(conversationKind(id)).toBe("other");
  });
});

// Spaces' note for an agent's own run names these ids; its claw/events.test.ts pins the same two.
describe("the conversations Spaces computes too", () => {
  it("are an automation run's, from its session id, and an episode's drafts', from its id and the agent", () => {
    expect(agentRunConversationId("exec-1:step_0")).toBe("automation-ae936d429a82f2ba2d254f504e0f7d24");
    expect(proactivityConversationId("ep-1", "helper")).toBe("proactivity_ep-1_helper");
  });
});
