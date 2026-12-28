import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { begunBefore, lastLlmCall, markRunBegun, resumeNote } from "../src/handover.js";
import { useRuntimeTestKey } from "./runtime-test-key.js";

useRuntimeTestKey();

describe("a later start of a run", () => {
  it("continues the session only when an earlier start sent it this run's task", () => {
    const session = SessionManager.inMemory("/tmp");
    const first = { run: "run-1", start: "a" };
    expect(begunBefore(session.getEntries(), first)).toBe(false);
    markRunBegun(session, first);
    // A second provider within the same start sends the task as before.
    expect(begunBefore(session.getEntries(), first)).toBe(false);
    expect(begunBefore(session.getEntries(), { run: "run-1", start: "b" })).toBe(true);
    expect(begunBefore(session.getEntries(), { run: "run-2", start: "b" })).toBe(false);
  });

  it("numbers its model calls after the earlier ones", () => {
    const reply = { type: "message", message: { role: "assistant" } };
    expect(lastLlmCall([reply, { type: "message", message: { role: "user" } }, reply])).toBeGreaterThanOrEqual(2);
  });

  it("is told which background tasks were stopped", () => {
    expect(resumeNote("the task", ["research"])).toMatch(/will not be delivered: research\.[\s\S]*Original task: the task/);
  });
});

describe("the drain's handover request", () => {
  afterEach(() => vi.useRealTimers());

  it("is only for runs that can go back to the queue, and doesn't stop one that must finish", async () => {
    const { ensureActiveRun, finishActiveRun, requestActiveRunHandoffs } = await import("../src/routes/run.js");
    vi.useFakeTimers();
    const start = (id: string, more: object) => Object.assign(ensureActiveRun(id, { userId: "u", callbackUrl: "http://claw.invalid/result" }), more);
    const direct = start("direct", {});
    const queued = start("queued", { canHandOver: true });
    const holding = start("holding", { canHandOver: true, mustFinish: () => true });
    expect(requestActiveRunHandoffs(1_000)).toBe(2);
    expect(direct.handoffRequested).toBeUndefined();
    vi.advanceTimersByTime(1_000);
    expect([direct, queued, holding].map((r) => r.abortController.signal.aborted)).toEqual([false, true, false]);
    for (const [id, r] of [["direct", direct], ["queued", queued], ["holding", holding]] as const) finishActiveRun(id, r);
  }, 30_000);
});
