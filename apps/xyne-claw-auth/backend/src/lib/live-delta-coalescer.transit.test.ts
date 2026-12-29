import { afterEach, describe, expect, it, vi } from "vitest";

// A module this imports needs a key at load; any value does for these tests.
vi.hoisted(() => {
  process.env["ENCRYPTION_KEY"] ??= "0".repeat(64);
});

const published: Array<Record<string, unknown>> = [];
const writes: string[] = [];
vi.mock("./live-conversation-bus.js", () => ({ publishLiveEvent: (_conv: string, e: Record<string, unknown>) => void published.push(e) }));
vi.mock("../repositories/index.js", () => ({
  chatMessageRepository: new Proxy({}, { get: (_t, k) => async () => void writes.push(String(k)) }),
  agentRunRepository: { findBySessionId: async () => null },
}));

const { pushDelta, endDeltaCoalescer } = await import("./live-delta-coalescer.js");

afterEach(() => {
  vi.useRealTimers();
  published.length = 0;
  writes.length = 0;
});

describe("a transit run's deltas", () => {
  it("reach viewers as chunks, one envelope each, and nothing partial is stored", async () => {
    vi.useFakeTimers();
    pushDelta("sess-t", "conv-1", "agent", "plain ", undefined, "u1", "1:0");
    pushDelta("sess-t", "conv-1", "agent", "ENC:s1|run_1|1.0|abc", undefined, "u1", "1:1");
    pushDelta("sess-t", "conv-1", "agent", undefined, "ENC:s1|run_1|1.1|def", "u1", "1:2");
    await vi.advanceTimersByTimeAsync(1_100);
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      textDelta: "plain ",
      chunks: [
        { type: "text", delta: "plain ", partId: "1:0" },
        { type: "text", delta: "ENC:s1|run_1|1.0|abc", partId: "1:1" },
        { type: "reasoning", delta: "ENC:s1|run_1|1.1|def", partId: "1:2" },
      ],
    });
    expect(published[0]).not.toHaveProperty("reasoningDelta");
    expect(writes).toEqual([]);
    endDeltaCoalescer("sess-t");
  });

  it("publish even when a batch holds only envelopes", async () => {
    vi.useFakeTimers();
    pushDelta("sess-e", "conv-1", "agent", "ENC:s1|run_2|1.0|abc", undefined, "u1", "1:0");
    await vi.advanceTimersByTimeAsync(300);
    expect(published).toEqual([expect.objectContaining({ chunks: [{ type: "text", delta: "ENC:s1|run_2|1.0|abc", partId: "1:0" }] })]);
    endDeltaCoalescer("sess-e");
  });
});
