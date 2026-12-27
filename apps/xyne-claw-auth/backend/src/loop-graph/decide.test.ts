import { beforeEach, describe, expect, it, vi } from "vitest";

const judgePass = vi.hoisted(() => vi.fn());
vi.mock("../lib/data-plane.js", () => ({ judgePass }));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const { judgeNode, decided, unsure } = await import("./decide.js");

const RESULT = `⟦ref:r_${"a".repeat(24)}⟧ and a footer`;
type Ledger = { decision?: import("./decide.js").Decision };
type Ctx = { sessionId?: string; result?: string };
const decide = async (judge: import("../lib/data-plane.js").PassJudge | undefined, ctx: Ctx) =>
  (await judgeNode<Ledger, Ctx>({ judge, pass: (_l, c) => c }).run!({}, ctx))?.ledger?.decision;

describe("judgeNode", () => {
  beforeEach(() => void judgePass.mockReset());

  it("asks for the pass's stored result to be judged and keeps the answers on the ledger", async () => {
    const answers = { condition: { value: true, confidence: 0.9, unsure: false } };
    judgePass.mockResolvedValue({ answers, unavailable: false });
    expect(await decide({ text: "t_1" }, { sessionId: "s-1", result: RESULT })).toEqual({ answers, unavailable: false });
    expect(judgePass).toHaveBeenCalledWith("s-1", RESULT, { text: "t_1" });
  });

  it("is unavailable when the call fails", async () => {
    judgePass.mockRejectedValue(new Error("no answer"));
    expect(await decide({ kind: "ui-test" }, { sessionId: "s-1", result: RESULT })).toEqual({ answers: {}, unavailable: true, error: "no answer" });
  });

  it("is unavailable, and asks nothing, without a judge or without references in the result", async () => {
    expect(await decide(undefined, { sessionId: "s-1", result: RESULT })).toEqual({ answers: {}, unavailable: true, error: "no stored judge question" });
    expect(await decide({ kind: "ui-test" }, { sessionId: "s-1", result: "plain words" })).toEqual({ answers: {}, unavailable: true, error: "nothing to judge" });
    expect(await decide({ kind: "ui-test" }, { sessionId: "s-1" })).toEqual({ answers: {}, unavailable: true, error: "nothing to judge" });
    expect(judgePass).not.toHaveBeenCalled();
  });
});

describe("decided / unsure", () => {
  const sure = { answers: { broken: { value: true, confidence: 0.9, unsure: false } }, unavailable: false };
  const doubtful = { answers: { broken: { value: true, confidence: 0.4, unsure: true } }, unavailable: false };
  it("only counts a confident answer as decided", () => {
    expect(decided(sure, "broken", true)).toBe(true);
    expect(decided(sure, "broken", false)).toBe(false);
    expect(decided(doubtful, "broken", true)).toBe(false);
  });
  it("treats low confidence, a missing answer and an outage as unsure", () => {
    expect(unsure(sure, "broken")).toBe(false);
    expect(unsure(doubtful, "broken")).toBe(true);
    expect(unsure(sure, "other")).toBe(true);
    expect(unsure({ answers: {}, unavailable: true }, "broken")).toBe(true);
    expect(unsure(undefined, "broken")).toBe(true);
  });
});
