import { describe, it, expect, vi, beforeEach } from "vitest";

const revealRefs = vi.fn();
const dataPlaneRunFor = vi.fn();
const takeUnfinished = vi.fn(async () => []);
const isTransitRun = vi.fn(async () => false);
const isSameRun = vi.fn();
class DataPlaneError extends Error {
  constructor(readonly status: number, message: string, readonly reason?: string) { super(message); }
}
vi.mock("./data-plane.js", () => ({ DataPlaneError, revealRefs, dataPlaneRunFor, isTransitRun }));
vi.mock("../repositories/agentRunRepository.js", () => ({ agentRunRepository: { isSameRun } }));
vi.mock("./data-plane-reply.js", () => ({ takeUnfinished }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ warn: () => {}, info: () => {}, error: () => {} }) }));

const { ANSWER_NOT_KEPT, FILES_ONLY_ANSWER } = await import("xyne-claw-shared/text-refs");
const { deliveredPost, revealAnswer, revealAnswerBody, revealForDelivery, storedAnswer, SEALED_REPLY, RUN_CUT_OFF } = await import("./reveal-answer.js");

const A = "r_00000000000000000000000a";
const T = "r_00000000000000000000000b";
const m = (id: string) => `⟦ref:${id}⟧`;

beforeEach(() => {
  revealRefs.mockReset();
  takeUnfinished.mockClear();
  dataPlaneRunFor.mockReset().mockResolvedValue("run_1");
});

describe("revealAnswer", () => {
  it("fills the answer and the parts from the session's run; what isn't revealed stays a marker", async () => {
    revealRefs.mockResolvedValue({ [A]: "The answer" });
    const out = await revealAnswer("sess-1", {
      sessionId: "sess-1",
      status: "completed",
      result: `${m(A)}\n\n— done`,
      parts: [{ type: "text", id: "1:0", text: m(A) }, { type: "tool", id: "t1" }],
      quoted: m(T),
    });
    expect(revealRefs).toHaveBeenCalledWith("run_1", [A, T]);
    expect(out).toEqual({
      sessionId: "sess-1",
      status: "completed",
      result: "The answer\n\n— done",
      parts: [{ type: "text", id: "1:0", text: "The answer" }, { type: "tool", id: "t1" }],
      quoted: m(T),
    });
  });

  it("leaves a payload without markers alone and doesn't call the data plane", async () => {
    const payload = { sessionId: "s", result: "plain" };
    expect(await revealAnswer("s", payload)).toBe(payload);
    expect(dataPlaneRunFor).not.toHaveBeenCalled();
  });

  it("answers 503 on a result route when the data plane fails, so the runtime retries", async () => {
    revealRefs.mockRejectedValue(new Error("down"));
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn(), locals: {} };
    const next = vi.fn();
    await revealAnswerBody({ body: { sessionId: "s", result: m(A) }, params: {} } as never, res as never, next);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(next).not.toHaveBeenCalled();
  });

  it("on a result route, keeps the body as it came and puts the revealed copy beside it", async () => {
    revealRefs.mockResolvedValue({ [A]: "The answer" });
    const req = { body: { sessionId: "s", status: "completed", result: m(A) }, params: {} };
    const res = { locals: {} as Record<string, unknown> };
    const next = vi.fn();
    await revealAnswerBody(req as never, res as never, next);
    expect(req.body.result).toBe(m(A));
    expect(res.locals["delivered"]).toEqual({ ...req.body, result: "The answer" });
    expect(next).toHaveBeenCalled();
  });
});

describe("revealForDelivery", () => {
  it("never takes an answer down to nothing, in its result or its parts", async () => {
    revealRefs.mockResolvedValue({});
    const payload = { sessionId: "s", parts: [{ type: "text", id: "1:0", text: m(T) }] };
    expect(await revealForDelivery("s", payload)).toEqual(payload);
  });

  it("keeps an answer it couldn't open as it came, rather than posting it empty", async () => {
    dataPlaneRunFor.mockResolvedValue(null);
    const payload = { sessionId: "s", result: m(A) };
    expect(await revealForDelivery("s", payload)).toEqual(payload);
  });

  it("takes a tool result the model quoted out of the answer: it isn't revealed, and the card keeps its marker", async () => {
    revealRefs.mockResolvedValue({ [A]: "The answer" });
    const out = await revealForDelivery("s", {
      sessionId: "s",
      result: `${m(A)} ${m(T)}`,
      parts: [{ type: "text", id: "1:0", text: `${m(A)} ${m(T)}` }],
      toolInvocations: [{ toolName: "search", result: m(T) }],
    });
    expect(out).toEqual({
      sessionId: "s",
      result: "The answer ",
      parts: [{ type: "text", id: "1:0", text: "The answer " }],
      toolInvocations: [{ toolName: "search", result: m(T) }],
    });
  });

  describe("in an output format", () => {
    const TEXT = 'She said "no",\nthen C:\\new';
    beforeEach(() => revealRefs.mockResolvedValue({ [A]: TEXT }));
    const delivered = async (result: string) => (await revealForDelivery("s", { sessionId: "s", status: "completed", result })).result;

    it("is valid JSON with the texts in it; one that isn't revealed is taken out", async () => {
      const result = JSON.stringify({ title: m(A), rows: [{ note: `${m(A)} / ${m(A)}`, quoted: m(T) }], total: 3 }, null, 2);
      expect(JSON.parse(await delivered(result))).toEqual({ title: TEXT, rows: [{ note: `${TEXT} / ${TEXT}`, quoted: "" }], total: 3 });
    });

    it("is the filled template, or the text itself where it only looks like JSON", async () => {
      expect(await delivered(`# ${m(A)}\n\n- ${m(A)}`)).toBe(`# ${TEXT}\n\n- ${TEXT}`);
      expect(await delivered(`{ ${m(A)} }`)).toBe(`{ ${TEXT} }`);
    });

    it("is as the runtime sent it when it is readable", async () => {
      const payload = { sessionId: "s", status: "completed", result: '{ "a": "say \\"hi\\"", "n": 1.0 }' };
      expect(await revealForDelivery("s", payload)).toBe(payload);
    });
  });

  it("never delivers a copilot reply's marker: what it quoted stays sealed", async () => {
    revealRefs.mockResolvedValue({ [A]: "Shipped" });
    const out = await revealForDelivery("s", { sessionId: "s", result: "", pendingResponses: [{ responseId: "1", message: m(A) }, { responseId: "2", message: m(T) }] });
    expect(out).toMatchObject({ pendingResponses: [{ responseId: "1", message: "Shipped" }, { responseId: "2", message: SEALED_REPLY }] });
  });

  it("checks the filled answer's citations against the filled cards and the session's tokens", async () => {
    revealRefs.mockResolvedValue({ [A]: "Login breaks [clf-call_1#1], fixed in [clf-old#2], see [clf-made_up#9].", [T]: "[clf-call_1#1] PROJ-1 broken" });
    const out = await revealForDelivery("s", {
      sessionId: "s",
      result: m(A),
      parts: [{ type: "text", id: "1:0", text: m(A) }, { type: "tool", id: "t1" }],
      toolInvocations: [{ toolName: "jira__search", result: m(T) }],
      citationTokens: ["[clf-old#2]"],
    });
    expect(out.result).toBe("Login breaks [clf-call_1#1], fixed in [clf-old#2], see.");
    expect(out.parts[0]).toEqual({ type: "text", id: "1:0", text: out.result });
    expect(out.parts[1]).toEqual({ type: "tool", id: "t1" });
  });

  it("leaves a result without citationTokens as the runtime sent it", async () => {
    const payload = { sessionId: "s", result: "see [clf-made_up#9]" };
    expect(await revealForDelivery("s", payload)).toBe(payload);
  });
});

describe("a replayed answer", () => {
  const post = { sessionId: "retry", status: "completed", result: m(A), answerSession: "first" };
  beforeEach(() => {
    isSameRun.mockReset().mockResolvedValue(true);
    dataPlaneRunFor.mockImplementation(async (session: string) => `run of ${session}`);
    revealRefs.mockImplementation(async (runId: string) => (runId === "run of first" ? { [A]: "The answer" } : {}));
  });

  it("is opened from the attempt that wrote it", async () => {
    expect(await deliveredPost(post)).toMatchObject({ sessionId: "retry", result: "The answer" });
    expect(isSameRun).toHaveBeenCalledWith("retry", "first");
  });

  it("is not opened from a session of another run", async () => {
    isSameRun.mockResolvedValue(false);
    expect(await deliveredPost(post)).toMatchObject({ result: ANSWER_NOT_KEPT });
    expect(revealRefs.mock.calls.map(([runId]) => runId)).toEqual(["run of retry"]);
  });

  it("says that it was lost once its run has expired", async () => {
    revealRefs.mockRejectedValue(new DataPlaneError(409, "expired", "run-expired"));
    expect(await deliveredPost(post)).toMatchObject({ result: ANSWER_NOT_KEPT });
  });

  it("can be stored with the sentence in its place", async () => {
    const { storedValueOk } = await import("../db.js");
    for (const text of [ANSWER_NOT_KEPT, FILES_ONLY_ANSWER]) expect(storedValueOk("AgentRun", "result", text)).toBe(true);
    expect(storedValueOk("AgentRun", "result", "42 invoices are open")).toBe(false);
  });

  it("is asked for again when the data plane is down", async () => {
    revealRefs.mockRejectedValue(new DataPlaneError(503, "down"));
    await expect(deliveredPost(post)).rejects.toThrow("down");
  });

  it("stays markers for the browser in a transit run", async () => {
    isTransitRun.mockResolvedValue(true);
    expect(await deliveredPost(post)).toMatchObject({ result: m(A) });
    isTransitRun.mockResolvedValue(false);
  });
});

describe("a stopped run's answer", () => {
  it("keeps the words the user saw for the block that never finished", async () => {
    revealRefs.mockResolvedValue({ [A]: "First paragraph.", [T]: "Half of a sen" });
    takeUnfinished.mockResolvedValueOnce([{ kind: "reasoning", partId: "2:0", text: "thinking" }, { kind: "text", partId: "2:1", text: m(T) }] as never);
    const stored = await storedAnswer("s", { sessionId: "s", status: "cancelled", result: m(A), parts: [{ type: "text", id: "1:0", text: m(A) }] });
    expect(stored.result).toBe(`${m(A)}\n\n${m(T)}`);
    expect(stored.parts).toEqual([
      { type: "text", id: "1:0", text: m(A) },
      { type: "reasoning", id: "2:0", text: "thinking" },
      { type: "text", id: "2:1", text: m(T) },
    ]);
    expect((await revealForDelivery("s", stored)).result).toBe("First paragraph.\n\nHalf of a sen");
  });

  it("is untouched for a completed run", async () => {
    const payload = { sessionId: "s", status: "completed", result: "done" };
    expect(await storedAnswer("s", payload)).toBe(payload);
    expect(takeUnfinished).not.toHaveBeenCalled();
  });
});

describe("a transit run", () => {
  it("delivers its answer as stored, markers for the browser to open", async () => {
    isTransitRun.mockResolvedValue(true as never);
    const payload = { sessionId: "s", status: "completed", result: m(A), citationTokens: [] };
    expect(await revealForDelivery("s", payload)).toBe(payload);
    expect(revealRefs).not.toHaveBeenCalled();
    isTransitRun.mockResolvedValue(false as never);
  });
});

describe("an answer whose run is gone", () => {
  it("says it was cut off in Spaces; a browser still gets the markers it can open, and plain text passes", async () => {
    dataPlaneRunFor.mockResolvedValue(undefined);
    const answer = { status: "completed", result: `Here: ${m(A)}`, parts: [{ type: "text", text: m(A) }] };
    expect(await revealForDelivery("s", answer, { keepFiles: true })).toEqual({ status: "completed", result: RUN_CUT_OFF, parts: [] });
    const copilot = { result: "", pendingResponses: [{ responseId: "1", message: m(A) }, { responseId: "2", message: "ok" }], twinDelivery: { message: m(A) } };
    expect(await revealForDelivery("s", copilot, { keepFiles: true })).toEqual({ result: "", pendingResponses: [{ responseId: "1", message: RUN_CUT_OFF }, { responseId: "2", message: "ok" }] });
    const plan = { result: "", pendingPlan: { title: m(A), todos: [{ id: "1", title: m(A) }] }, pendingQuestions: [{ questionId: "q", question: m(A) }] };
    expect(await revealForDelivery("s", plan, { keepFiles: true })).toEqual({ result: RUN_CUT_OFF });
    // The run is there, but the data plane opened only the title.
    dataPlaneRunFor.mockResolvedValue({ runId: "r" });
    revealRefs.mockResolvedValue(new Map([[A, "Title"]]));
    const half = { result: "", pendingPlan: { title: m(A), todos: [{ id: "1", title: m(T) }] } };
    expect(await revealForDelivery("s", half, { keepFiles: true })).toEqual({ result: RUN_CUT_OFF });
    expect(await revealForDelivery("s", { ...half, result: "See below." }, { keepFiles: true })).toEqual({ result: `See below.\n\n${RUN_CUT_OFF}` });
    dataPlaneRunFor.mockResolvedValue(undefined);
    expect(await revealForDelivery("s", answer)).toEqual(answer);
    expect(await revealForDelivery("s", { result: "plain" }, { keepFiles: true })).toEqual({ result: "plain" });
  });
});
