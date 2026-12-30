import { describe, expect, it, vi } from "vitest";
import { xor } from "../src/xor.js";
import { collectJudgeExchanges, beginJudgeRun, setJudgeDebugSink } from "../src/judge-trace.js";
import { isolateEnv } from "./helpers/env.js";

const ENV = ["LITELLM_URL", "LITELLM_API_KEY", "JUDGE_BACKEND", "XOR_BACKEND"];
isolateEnv(ENV);

function jevUp(answers: Record<string, unknown>) {
  process.env["LITELLM_URL"] = "https://grid.test";
  process.env["LITELLM_API_KEY"] = "k";
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ answers }), { status: 200 }));
}

const Q = { a: { type: "noul" as const, instructions: "is it a question?" } };
const inRun = <T>(fn: () => Promise<T>): Promise<T> =>
  new Promise((resolve, reject) => setImmediate(() => fn().then(resolve, reject)));

describe("every Jev call leaves its full exchange", () => {
  it("in the run trace: judge_call carries input, questions and answers", async () => {
    jevUp({ a: { type: "noul", noul: 0.8 } });
    const events: Array<{ kind: string; data: Record<string, unknown> }> = [];
    await inRun(async () => {
      beginJudgeRun();
      setJudgeDebugSink((kind, data) => events.push({ kind, data }));
      await xor({ state: "STATE: user asked who owns X", questions: Q, purpose: "unit" });
    });
    const call = events.find((e) => e.kind === "judge_call")!;
    expect(call.data).toMatchObject({ purpose: "unit", backend: "xor", ok: true, questions: 1 });
    expect(call.data["state"]).toBe("STATE: user asked who owns X");
    expect(JSON.parse(String(call.data["questionSpec"]))).toEqual(Q);
    expect(JSON.parse(String(call.data["answers"]))).toEqual({ a: { type: "noul", noul: 0.8 } });
  });

  it("failures are recorded too, with the reason", async () => {
    process.env["LITELLM_URL"] = "https://grid.test";
    process.env["LITELLM_API_KEY"] = "k";
    vi.stubGlobal("fetch", async () => new Response("nope", { status: 500 }));
    const events: Array<{ kind: string; data: Record<string, unknown> }> = [];
    await inRun(async () => {
      beginJudgeRun();
      setJudgeDebugSink((kind, data) => events.push({ kind, data }));
      expect(await xor({ state: "s", questions: Q, purpose: "unit" })).toBeNull();
    });
    const call = events.find((e) => e.kind === "judge_call")!;
    expect(call.data).toMatchObject({ ok: false, answers: null });
    expect(String(call.data["error"])).toContain("500");
  });

  it("calls made before the trace exists (pre-run sites) are buffered, then flushed", async () => {
    jevUp({ a: { type: "noul", noul: 0.2 } });
    const events: string[] = [];
    await inRun(async () => {
      beginJudgeRun();
      await xor({ state: "pre-run state", questions: Q, purpose: "mode-router" });
      setJudgeDebugSink((kind, data) => events.push(`${kind}:${String(data["purpose"])}:${String(data["state"])}`));
    });
    expect(events).toEqual(["judge_call:mode-router:pre-run state"]);
  });

  it("sites outside a run can collect their exchanges", async () => {
    jevUp({ a: { type: "noul", noul: 0.6 } });
    const { exchanges } = await collectJudgeExchanges(() => xor({ state: "check state", questions: Q, purpose: "memory-update-check" }));
    expect(exchanges).toHaveLength(1);
    expect(exchanges[0]).toMatchObject({ purpose: "memory-update-check", state: "check state", ok: true });
  });
});
