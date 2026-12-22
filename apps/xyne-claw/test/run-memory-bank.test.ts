import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { bankIdForAgentOrg } from "xyne-claw-shared";
import { useRuntimeTestKey } from "./runtime-test-key.js";

useRuntimeTestKey();

// The queued path: stub the run body itself, keep executeRunFromPayload real.
const processTask = vi.fn(async () => {});
vi.mock("../src/routes/run.js", () => ({
  processTask,
  ensureActiveRun: () => ({ abortController: new AbortController() }),
  finishActiveRun: () => {},
  normalizeExperimentContext: () => undefined,
}));

const { runMemoryBankId } = await import("../src/memory-search.js");
const { executeRunFromPayload } = await import("../src/run-execution.js");

beforeEach(() => processTask.mockClear());

describe("runMemoryBankId", () => {
  it("uses the bank claw-auth sent", () => {
    expect(runMemoryBankId("helper", "org-1", " xyne-sent-helper ")).toBe("xyne-sent-helper");
  });
  it("else names the agent's bank in the run's org", () => {
    expect(runMemoryBankId("helper", "org-1", undefined)).toBe(bankIdForAgentOrg("helper", "org-1"));
  });
  it("has no bank without an org (no slug-only bank)", () => {
    expect(runMemoryBankId("helper", undefined, undefined)).toBeUndefined();
    expect(runMemoryBankId("helper", " ", "")).toBeUndefined();
  });
});

describe("queued run (executeRunFromPayload)", () => {
  const base = { sessionId: "s1", sessionToken: "t1", userId: "u1", task: "hi", agentSlug: "helper" };
  const bankArg = () => (processTask.mock.calls[0] as unknown[]).filter((a) => typeof a === "string" && a.startsWith("xyne-"));

  it("searches the agent's bank in the run's org", async () => {
    await executeRunFromPayload({ ...base, orgId: "org-1" });
    expect(bankArg()).toEqual([bankIdForAgentOrg("helper", "org-1")]);
  });

  it("passes the bank claw-auth sent", async () => {
    await executeRunFromPayload({ ...base, orgId: "org-1", memoryBankId: bankIdForAgentOrg("helper", "org-1") });
    expect(bankArg()).toEqual([bankIdForAgentOrg("helper", "org-1")]);
  });

  it("passes no bank when the run names no org", async () => {
    await executeRunFromPayload(base);
    expect(processTask).toHaveBeenCalledTimes(1);
    expect(bankArg()).toEqual([]);
  });
});

// /run calls processTask from inside its own module, so check it derives the bank the same way.
describe("/run handler", () => {
  it("derives the bank with runMemoryBankId from the payload's org", () => {
    const src = readFileSync(new URL("../src/routes/run.ts", import.meta.url), "utf8");
    expect(src).toContain("const memoryBankId = runMemoryBankId(agentSlug, orgId, payloadMemoryBankId);");
    expect(src).not.toMatch(/bankIdForAgent(Org)?\(/);
  });
});
