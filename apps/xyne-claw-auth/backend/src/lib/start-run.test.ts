import { describe, expect, it, vi } from "vitest";

const warn = vi.hoisted(() => vi.fn());
vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn, info: vi.fn() }),
}));

vi.mock("../config.js", () => ({
  CONFIG: {
    xyneClawUrl: "http://claw.local",
    internalUrl: "http://auth.local",
    clawSseTransport: false,
    encryptionKey: Buffer.alloc(32, 7),
    defaultAgentSlug: "assistant",
  },
}));

vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({}) } }));
vi.mock("xyne-claw-shared", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
}));

const { startRun } = await import("./start-run.js");

describe("startRun validation failures", () => {
  const input = (body: Record<string, unknown>) => ({
    body,
    isInternalRun: true,
    wantsSse: false,
  });

  it("returns ok:false with today's 400 for a missing task instead of throwing", async () => {
    const result = await startRun(input({ userId: "u1" }));

    expect(result).toEqual({
      ok: false,
      status: 400,
      code: "task-required",
      error: "task is required and must be a non-empty string",
    });
  });

  it("logs a refused start with its ids, and the length of what isn't one", async () => {
    await startRun(input({ userId: "u1", sessionId: "chat:s1/2", agentSlug: "two words" }));
    expect(warn).toHaveBeenLastCalledWith("[run] refused session=chat:s1/2 agent=9 chars conv=none status=400: task-required");
  });

  it("returns ok:false with today's 400 for a blank task", async () => {
    const result = await startRun(input({ userId: "u1", task: "   " }));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(400);
    expect(result.error).toBe("task is required and must be a non-empty string");
  });

  it("returns ok:false with today's 400 for a non-string callbackUrl", async () => {
    const result = await startRun(input({ userId: "u1", task: "hi", callbackUrl: 7 }));

    expect(result).toEqual({
      ok: false,
      status: 400,
      code: "bad-callback-url",
      error: "callbackUrl must be a string",
    });
  });

  it("returns ok:false with today's 400 for a malformed recordingRefs field", async () => {
    const result = await startRun(
      input({ userId: "u1", task: "hi", recordingRefs: "not-an-array" }),
    );

    expect(result).toEqual({
      ok: false,
      status: 400,
      code: "bad-recording-refs",
      error:
        "recordingRefs must contain at most four valid video references, each no larger than 1 GB",
    });
  });
});
