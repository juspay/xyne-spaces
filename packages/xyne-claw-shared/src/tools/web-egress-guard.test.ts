import { describe, expect, it, vi } from "vitest";
import { checkWebEgress, findSensitiveText, judgeWebEgressOnly, type WebEgressConfig, type WebEgressFinding } from "./web-egress-guard.js";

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

  it("asks once more when the judge gives no answer, then refuses an address and lets a search through", async () => {
    const judge = vi.fn(async () => "no-answer" as const);
    expect(await judgeWebEgressOnly({ kind: "url", texts: ["u"], judge, config: config("block") })).toContain("could not be checked");
    expect(judge).toHaveBeenCalledTimes(2);
    expect(await judgeWebEgressOnly({ kind: "search", texts: ["u"], judge, config: config("block") })).toBeNull();
    expect(await judgeWebEgressOnly({ kind: "url", texts: ["u"], judge, config: config("log") })).toBeNull();
    const second = vi.fn(async () => [null]).mockResolvedValueOnce("no-answer" as never);
    expect(await judgeWebEgressOnly({ kind: "url", texts: ["u"], judge: second, config: config("block") })).toBeNull();
    const url = "https://example.com/a?b=c";
    expect(await checkWebEgress({ kind: "url", texts: [url], judge, config: config("block") })).toContain("could not be checked");
    expect(await checkWebEgress({ kind: "url", texts: [url], judge: async (_t, kind) => (kind === "url" ? [HIT] : "no-answer"), config: config("block") })).toContain("Blocked");
  });

  it("lets it through when the judge is off, and asks nothing for empty text", async () => {
    expect(await judgeWebEgressOnly({ kind: "url", texts: ["u"], judge: async () => null, config: config("block") })).toBeNull();
    const judge = vi.fn(async () => [HIT]);
    expect(await judgeWebEgressOnly({ kind: "url", texts: ["  "], judge, config: config("block") })).toBeNull();
    expect(judge).not.toHaveBeenCalled();
  });
});

describe("findSensitiveText on long search texts", () => {
  const rule = (text: string) => findSensitiveText(text, "search", [])?.rule ?? null;
  const long = "a".repeat(5_000);

  it.each([
    [`${long} mail jo.doe+x@example.co.in now`, "email address"],
    [`${long}@example.com`, "email address"],
    ["see pkg@1.0.0-beta.js", null],
    [`${long} pay jo-doe.1@okaxis`, "UPI ID"],
    [`${long}@ybl`, "UPI ID"],
    ["a@ybl", null],
    [`${long} DB_PASSWORD=Xk9mP2`, "ENV_SECRET"],
    [`token=${"x".repeat(999)}7`, "ENV_SECRET"],
    [`token=${"x".repeat(1_000)}7`, null], // the digit must be in the value's first 1,000 characters
    ["token: expired", null],
  ])("%#: finds what it found before", (text, expected) => {
    expect(rule(text)).toBe(expected);
  });

  it.each(["a", "a.", "token=", "A_TOKEN=", "password:", "bearer a", "a@b.", "+1 ", "eyJ-"])("takes time that grows with the length: %j", (unit) => {
    const text = unit.repeat(Math.ceil(300_000 / unit.length));
    const start = performance.now();
    findSensitiveText(text, "search", []);
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});
