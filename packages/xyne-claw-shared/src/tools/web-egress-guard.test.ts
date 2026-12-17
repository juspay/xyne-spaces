import { describe, expect, it, vi } from "vitest";
import { judgeWebEgressOnly, type WebEgressConfig, type WebEgressFinding } from "./web-egress-guard.js";

const config = (jevMode: WebEgressConfig["jevMode"]): WebEgressConfig => ({ privateTerms: [], jevMode, jevTimeoutMs: 2_000 });
const HIT: WebEgressFinding = { category: "PII", rule: "a person's salary" };

describe("judgeWebEgressOnly (a webfetch URL that is still a ⟦ref⟧ marker)", () => {
  it("refuses on a finding in block mode", async () => {
    const judge = vi.fn(async () => [HIT]);
    expect(await judgeWebEgressOnly({ kind: "url", texts: ["⟦ref:r_1⟧"], judge, config: config("block") })).toMatch(/^Blocked: .*PII/);
    expect(judge).toHaveBeenCalledWith(["⟦ref:r_1⟧"], "url", 2_000);
  });

  it("only logs in log mode, and never asks in off mode", async () => {
    expect(await judgeWebEgressOnly({ kind: "url", texts: ["u"], judge: async () => [HIT], config: config("log") })).toBeNull();
    const judge = vi.fn(async () => [HIT]);
    expect(await judgeWebEgressOnly({ kind: "url", texts: ["u"], judge, config: config("off") })).toBeNull();
    expect(judge).not.toHaveBeenCalled();
  });

  it("fails open when the judge can't answer, and asks nothing for empty text", async () => {
    expect(await judgeWebEgressOnly({ kind: "url", texts: ["u"], judge: async () => null, config: config("block") })).toBeNull();
    const judge = vi.fn(async () => [HIT]);
    expect(await judgeWebEgressOnly({ kind: "url", texts: ["  "], judge, config: config("block") })).toBeNull();
    expect(judge).not.toHaveBeenCalled();
  });
});
