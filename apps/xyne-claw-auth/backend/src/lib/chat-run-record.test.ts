import { describe, expect, it, vi } from "vitest";
import { ANSWER_NOT_SEALED } from "xyne-claw-shared/text-refs";

vi.mock("../redis.js", () => ({ redisService: { publish: vi.fn(), getConnection: () => ({ publish: async () => 1 }) } }));
const started: Array<Record<string, unknown>> = [];
const setTask = vi.fn(async (_sessionId: string, _task: string, _command?: string) => 1);
const updateMessage = vi.fn(async (_id: string, _data: Record<string, unknown>) => ({}));
const setUnsentText = vi.fn(async (_id: string, _userId: string, _content: string) => ({ count: 1 }));
vi.mock("../repositories/index.js", () => ({
  agentRunRepository: {
    start: async (input: Record<string, unknown>) => { started.push(input); return input; },
    setTask: (id: string, task: string, command?: string) => setTask(id, task, command),
  },
  chatMessageRepository: {
    update: (id: string, data: Record<string, unknown>) => updateMessage(id, data),
    setUnsentText: (id: string, userId: string, content: string) => setUnsentText(id, userId, content),
  },
}));

const {
  alignPartsWithAnswer,
  beginChatRun,
  applyPartDelta,
  applyToolPart,
  finalTurnFields,
  normalizeAssistantParts,
  reasoningText,
  recordRunTask,
  widgetErrorContent,
} = await import("./chat-run-record.js");
type AssistantPart = import("./chat-run-record.js").AssistantPart;

describe("widgetErrorContent", () => {
  it("shows the notice of a finished run whose answer could not be sent, and the general one for any other error", () => {
    expect(widgetErrorContent(ANSWER_NOT_SEALED, "general")).toBe(ANSWER_NOT_SEALED);
    expect(widgetErrorContent("boom", "general")).toBe("general");
  });
});

describe("recordRunTask", () => {
  const marker = `⟦ref:r_${"a".repeat(24)}⟧`;

  it("gives the turn's own message and run the marker", async () => {
    await recordRunTask({ sessionId: "s1", userId: "u1", userMessageId: "m1" }, marker);
    expect(updateMessage).toHaveBeenCalledWith("m1", { content: marker, status: "completed" });
    expect(setTask).toHaveBeenCalledWith("s1", marker, undefined);
    expect(setUnsentText).not.toHaveBeenCalled();
  });

  it("keeps the command the text starts with on the run: the marker no longer shows it", async () => {
    await recordRunTask({ sessionId: "s3", userId: "u1" }, marker, "/design");
    expect(setTask).toHaveBeenLastCalledWith("s3", marker, "/design");
  });

  it("on a regenerate, gives it to the person's own question that was never sent", async () => {
    updateMessage.mockClear();
    await recordRunTask({ sessionId: "s2", userId: "u1", regeneratedMessageId: "m0" }, marker);
    expect(setUnsentText).toHaveBeenCalledWith("m0", "u1", marker);
    expect(updateMessage).not.toHaveBeenCalled();
  });

  it("throws when the run has no row", async () => {
    setTask.mockResolvedValueOnce(0);
    await expect(recordRunTask({ sessionId: "gone", userId: "u1" }, marker)).rejects.toThrow("no run row");
  });
});

describe("turn parts", () => {
  it("folds the stream in order, one part per claw block", () => {
    let parts: AssistantPart[] = [];
    parts = applyPartDelta(parts, { type: "reasoning", partId: "1:0", delta: "Let me ", at: "t0" });
    parts = applyPartDelta(parts, { type: "reasoning", partId: "1:0", delta: "look.", at: "t1" });
    parts = applyPartDelta(parts, { type: "text", partId: "1:1", delta: "Searching.", at: "t2" });
    parts = applyToolPart(parts, { toolCallId: "call_a" }, "t3");
    parts = applyToolPart(parts, { toolCallId: "call_child", parentToolCallId: "call_a" }, "t4");
    parts = applyToolPart(parts, { toolCallId: "call_a" }, "t5");
    parts = applyPartDelta(parts, { type: "reasoning", partId: "2:0", delta: "Found it.", at: "t6" });
    expect(parts).toEqual([
      { type: "reasoning", id: "1:0", text: "Let me look.", startedAt: "t0", endedAt: "t2" },
      { type: "text", id: "1:1", text: "Searching." },
      { type: "tool", id: "call_a" },
      { type: "reasoning", id: "2:0", text: "Found it.", startedAt: "t6" },
    ]);
  });

  it("without partIds (an older claw), starts a new part when the type changes", () => {
    let parts: AssistantPart[] = [];
    for (const [type, delta] of [["reasoning", "a"], ["reasoning", "b"], ["text", "c"], ["reasoning", "d"]] as const) {
      parts = applyPartDelta(parts, { type, delta });
    }
    expect(parts.map((p) => (p.type === "tool" ? p.type : `${p.type}:${p.text}`))).toEqual(["reasoning:ab", "text:c", "reasoning:d"]);
  });

  it("reasoningText joins every thinking block", () => {
    expect(
      reasoningText([
        { type: "reasoning", id: "1", text: "one " },
        { type: "text", id: "2", text: "x" },
        { type: "reasoning", id: "3", text: "two" },
      ]),
    ).toBe("one\n\ntwo");
  });

  it("alignPartsWithAnswer ends the timeline in exactly the stored answer", () => {
    const parts: AssistantPart[] = [
      { type: "text", id: "a", text: "Looking." },
      { type: "tool", id: "t" },
      { type: "text", id: "b", text: "Answer." },
      { type: "text", id: "c", text: "draft", superseded: true },
    ];
    expect(alignPartsWithAnswer(parts, "Answer.", "Answer.")).toBe(parts);
    const withSources = alignPartsWithAnswer(parts, "Answer.", "Answer.\n\nSources: [1]")!;
    expect(withSources[2]).toEqual({ type: "text", id: "b", text: "Answer.\n\nSources: [1]" });
    expect(withSources[3]).toEqual(parts[3]);
    expect(alignPartsWithAnswer(parts, "Answer.", "Something went wrong")).toBeNull();
    expect(alignPartsWithAnswer([{ type: "tool", id: "t" }], "", "Rescued")).toEqual([
      { type: "tool", id: "t" },
      { type: "text", id: "final", text: "Rescued" },
    ]);
  });

  it("normalizeAssistantParts keeps only well-formed parts", () => {
    expect(normalizeAssistantParts(null)).toBeNull();
    expect(normalizeAssistantParts([{ type: "bogus", id: "x" }])).toBeNull();
    expect(
      normalizeAssistantParts([
        { type: "text", id: "t", text: "hi", extra: 1 },
        { type: "tool" },
        { type: "tool", id: "a" },
        { type: "reasoning", id: "r", text: "x", startedAt: "s", endedAt: 5 },
      ]),
    ).toEqual([
      { type: "text", id: "t", text: "hi" },
      { type: "tool", id: "a" },
      { type: "reasoning", id: "r", text: "x", startedAt: "s" },
    ]);
  });
});

describe("finalTurnFields", () => {
  const parts = [
    { type: "reasoning", id: "1:0", text: "Think." },
    { type: "text", id: "1:1", text: "Answer." },
  ];

  it("a completed run stores its parts, lined up with the stored answer", () => {
    const turn = finalTurnFields({ status: "completed", modelAnswer: "Answer.", storedAnswer: "Answer. [1]", callbackParts: parts, callbackReasoning: "Think." });
    expect(turn).toEqual({ parts: [parts[0], { type: "text", id: "1:1", text: "Answer. [1]" }] });
  });

  it("anything else stores no parts and the callback's whole thinking; nothing partial is read", () => {
    expect(finalTurnFields({ status: "failed", modelAnswer: "", storedAnswer: "Error", callbackParts: parts, callbackReasoning: " Think. " })).toEqual({ parts: null, reasoning: "Think." });
    expect(finalTurnFields({ status: "cancelled", modelAnswer: "", storedAnswer: "", callbackParts: null, callbackReasoning: null })).toEqual({ parts: null });
  });
});

describe("beginChatRun", () => {
  it("records the turn's channel and workspace on its run's row", async () => {
    await beginChatRun({ sessionId: "s-1", userId: "u-1", agentSlug: "assistant", orgId: "org-1", task: "hi", conversationId: "c-1", channelId: "chan-1", workspaceId: "ws-1" });
    expect(started.at(-1)).toMatchObject({ sessionId: "s-1", channelId: "chan-1", workspaceId: "ws-1" });
  });
});
