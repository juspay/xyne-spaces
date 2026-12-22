import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ set: vi.fn(), get: vi.fn(), connect: vi.fn() }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: m.connect } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

const { claimOnce } = await import("./claim-once.js");
const { claimEventJti, claimDelegationJti } = await import("./spaces-event-replay.js");

describe("claimOnce", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    m.connect.mockReset().mockReturnValue({ set: m.set, get: m.get });
    m.set.mockReset();
    m.get.mockReset().mockResolvedValue("another call's value");
  });
  afterEach(() => { vi.useRealTimers(); });

  it("is fresh once, in one atomic call with a TTL", async () => {
    m.set.mockResolvedValueOnce("OK").mockResolvedValueOnce(null);
    expect(await claimOnce("k:1", 900)).toBe("fresh");
    expect(await claimOnce("k:1", 900)).toBe("replay");
    expect(m.set).toHaveBeenCalledWith("k:1", expect.any(String), "EX", 900, "NX");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is unavailable, every time, when Redis errors or there is no connection", async () => {
    m.set.mockRejectedValue(new Error("down"));
    expect([await claimOnce("k:2", 900), await claimOnce("k:2", 900)]).toEqual(["unavailable", "unavailable"]);
    m.connect.mockImplementation(() => { throw new Error("no redis"); });
    expect(await claimOnce("k:2", 900)).toBe("unavailable");
  });

  it("keeps event and delegation ids apart, each for 15 minutes", async () => {
    m.set.mockResolvedValue("OK");
    await claimEventJti("j1");
    await claimDelegationJti("j1");
    expect(m.set.mock.calls).toEqual([
      ["spaces-event-replay:j1", expect.any(String), "EX", 900, "NX"],
      ["spaces-delegation-replay:j1", expect.any(String), "EX", 900, "NX"],
    ]);
  });

  it("stops waiting for a Redis that never answers", async () => {
    m.set.mockReturnValue(new Promise(() => {}));
    const claim = claimOnce("k:3", 900);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await claim).toBe("unavailable");
  });

  it("given longer, waits for the one command it sent", async () => {
    m.set.mockReturnValue(new Promise((resolve) => setTimeout(() => resolve("OK"), 90_000)));
    const claim = claimOnce("k:4", 900, 120_000);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(await claim).toBe("fresh");
    expect(m.set).toHaveBeenCalledOnce();
  });

  it("given longer, tries again after an error, and gives up in the end", async () => {
    m.set.mockRejectedValueOnce(new Error("READONLY")).mockResolvedValueOnce("OK");
    const claim = claimOnce("k:5", 900, 120_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await claim).toBe("fresh");

    m.set.mockRejectedValue(new Error("down"));
    const never = claimOnce("k:6", 900, 120_000);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await never).toBe("unavailable");
  });

  it("is fresh when the key holds this call's own value: its command was sent again", async () => {
    m.set.mockResolvedValue(null);
    m.get.mockImplementation(async () => m.set.mock.calls.at(-1)![1]);
    expect(await claimOnce("k:7", 900)).toBe("fresh");

    // Claimed, but answered with an error; the next try finds its own value.
    m.set.mockReset().mockRejectedValueOnce(new Error("reset")).mockResolvedValue(null);
    const claim = claimOnce("k:8", 900, 120_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await claim).toBe("fresh");
    expect(m.set.mock.calls[0]![1]).toBe(m.set.mock.calls[1]![1]);
  });
});
