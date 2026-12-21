import { describe, expect, it, vi } from "vitest";

vi.mock("../../lib/run-control.js", () => ({ cloneSession: vi.fn() }));

const { unrunTurnReplay, resolvePiConversationIdForPath, branchPiConversationId } = await import("./branching.js");

type Row = Parameters<typeof unrunTurnReplay>[0][number];
const row = (id: string, role: string, parentId: string | null, at: number, content = "text", status: string | null = null): Row => ({
  id,
  role,
  parentId,
  createdAt: new Date(at),
  content,
  status,
});

describe("unrunTurnReplay", () => {
  it("a normal send that never ran: runs on its parent's session, with no clone, once its failed reply is dropped", () => {
    const messages = [
      row("u-0", "user", null, 1),
      row("a-0", "assistant", "u-0", 2, "answer", "completed"),
      row("u-1", "user", "a-0", 3, ""),
      row("a-1", "assistant", "u-1", 4, "intake-key-changed", "failed"),
    ];
    const replay = unrunTurnReplay(messages, "u-1", "chat-1");
    expect(replay).toEqual({ staleReplyIds: ["a-1"], piConversationId: "chat-1", cloneFrom: null });

    // With the failed reply gone and the new one in its place, the path still resolves to that session.
    const after = [...messages.filter((m) => m.id !== "a-1"), row("a-2", "assistant", "u-1", 5, "", "running")];
    expect(resolvePiConversationIdForPath(after, "a-2", "chat-1")).toBe("chat-1");
  });

  it("a first turn that never ran has no session to clone", () => {
    const messages = [row("u-0", "user", null, 1, ""), row("a-0", "assistant", "u-0", 2, "plain-task-required", "failed")];
    expect(unrunTurnReplay(messages, "u-0", "chat-1")).toEqual({ staleReplyIds: ["a-0"], piConversationId: "chat-1", cloneFrom: null });
  });

  it("an edit that never ran: clones from the message it replaced, as the edit asked", () => {
    const messages = [
      row("u-0", "user", null, 1),
      row("a-0", "assistant", "u-0", 2, "answer", "completed"),
      row("u-1", "user", "a-0", 3),
      row("a-1", "assistant", "u-1", 4, "answer", "completed"),
      row("u-1b", "user", "a-0", 5, ""),
      row("a-1b", "assistant", "u-1b", 6, "intake-key-changed", "failed"),
    ];
    const replay = unrunTurnReplay(messages, "u-1b", "chat-1");
    expect(replay.staleReplyIds).toEqual(["a-1b"]);
    expect(replay.cloneFrom).toEqual({ piConversationId: "chat-1", messageId: "u-1" });

    // The new reply's branch is the one the tree resolves to afterwards.
    const after = [...messages.filter((m) => m.id !== "a-1b"), row("a-2", "assistant", "u-1b", 7, "", "running")];
    expect(resolvePiConversationIdForPath(after, "a-2", "chat-1")).toBe(branchPiConversationId("chat-1", "a-2"));
  });

  it("keeps a reply that is not a failed one", () => {
    const messages = [row("u-0", "user", null, 1, ""), row("a-0", "assistant", "u-0", 2, "", "running")];
    expect(unrunTurnReplay(messages, "u-0", "chat-1").staleReplyIds).toEqual([]);
  });
});
