import { describe, it, expect } from "vitest";
import { useRuntimeTestKey } from "./runtime-test-key.js";

useRuntimeTestKey();


describe("run-execution module surface", () => {
  it("exports executeRunFromPayload", async () => {
    const mod = await import("../src/run-execution.js");
    expect(typeof mod.executeRunFromPayload).toBe("function");
    expect(mod.executeRunFromPayload.length).toBeGreaterThanOrEqual(1);
  });

  it("refuses a queued run whose cwd is outside the allowed roots, as /run does", async () => {
    const { executeRunFromPayload } = await import("../src/run-execution.js");
    const { getActiveRunCount } = await import("../src/routes/run.js");
    const before = getActiveRunCount();
    expect(await executeRunFromPayload({ sessionId: "queued-cwd", sessionToken: "t", userId: "u1", task: "x", cwd: "/etc" } as never)).toBe("failed");
    expect(getActiveRunCount()).toBe(before);
  });

  it("run route module still imports and exposes its drain helpers", async () => {
    const mod = await import("../src/routes/run.js");
    expect(mod.runRouter).toBeDefined();
    expect(typeof mod.processTask).toBe("function");
    expect(typeof mod.ensureActiveRun).toBe("function");
    expect(typeof mod.finishActiveRun).toBe("function");
    expect(typeof mod.requestActiveRunHandoffs).toBe("function");
  });

  it("ensureActiveRun registers once and finishActiveRun clears it", async () => {
    const { ensureActiveRun, finishActiveRun, getActiveRunCount } = await import("../src/routes/run.js");
    const sessionId = `run-execution-test-${Date.now()}`;
    const before = getActiveRunCount();
    const first = ensureActiveRun(sessionId, { userId: " u1 ", agentSlug: "tester" });
    const second = ensureActiveRun(sessionId, { userId: "other" });
    expect(second).toBe(first);
    expect(first.userId).toBe("u1");
    expect(first.agentSlug).toBe("tester");
    expect(getActiveRunCount()).toBe(before + 1);
    finishActiveRun(sessionId, first);
    expect(getActiveRunCount()).toBe(before);
  });

  it("startRunQueueWorker returns null when REDIS_HOST is unset", async () => {
    const { startRunQueueWorker } = await import("../src/run-queue-worker.js");
    const prev = process.env["REDIS_HOST"];
    delete process.env["REDIS_HOST"];
    expect(startRunQueueWorker()).toBeNull();
    if (prev !== undefined) process.env["REDIS_HOST"] = prev;
  });
});
