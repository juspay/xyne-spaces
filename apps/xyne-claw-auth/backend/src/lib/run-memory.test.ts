import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bankIdForAgentOrg } from "xyne-claw-shared";
import { runMemoryFields } from "./run-memory.js";

describe("runMemoryFields (forwarded to the runtime)", () => {
  it("sends the org and the agent's bank in that org", () => {
    expect(runMemoryFields("helper", "org-1")).toEqual({ orgId: "org-1", memoryBankId: bankIdForAgentOrg("helper", "org-1") });
    expect(runMemoryFields("helper", "org-1").memoryBankId).not.toBe(runMemoryFields("helper", "org-2").memoryBankId);
  });

  it("sends no bank for the twin (fixed bank) or the default agent (no slug)", () => {
    expect(runMemoryFields("digital-twin", "org-1")).toEqual({ orgId: "org-1" });
    expect(runMemoryFields(undefined, "org-1")).toEqual({ orgId: "org-1" });
  });

  // start-run.ts can't be imported in this test env (see baseline-fail.txt), so check the allowlist's text.
  it("is spread into start-run's forwarded run body", () => {
    const src = readFileSync(new URL("./start-run.ts", import.meta.url), "utf8");
    const forward = src.slice(src.indexOf("const forwardBody = {"), src.indexOf("return {\n      ok: true,"));
    expect(forward).toContain("...runMemoryFields(agentSlug, agent.orgId),");
  });
});
