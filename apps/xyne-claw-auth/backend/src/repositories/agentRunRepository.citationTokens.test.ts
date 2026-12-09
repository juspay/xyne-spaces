import { describe, expect, it, vi } from "vitest";

vi.mock("../db.js", () => ({ prisma: {} }));

const { clawMetricsFields } = await import("./agentRunRepository.js");

describe("clawMetricsFields: citation tokens", () => {
  it("carries a data-plane run's tokens to finalize; anything else is left out", () => {
    expect(clawMetricsFields({ citationTokens: ["[clf-call_1#1]"] })).toEqual({ citationTokens: ["[clf-call_1#1]"] });
    expect(clawMetricsFields({ citationTokens: ["[clf-call_1#1]", 3] })).toEqual({});
    expect(clawMetricsFields({ citationTokens: "x" })).toEqual({});
  });
});
