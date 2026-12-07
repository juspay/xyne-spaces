import { describe, expect, it, vi } from "vitest";

vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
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

const { startRun, refuseLostProviderIntent } = await import("./start-run.js");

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
      error: "task is required and must be a non-empty string",
    });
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
      error:
        "recordingRefs must contain at most four valid video references, each no larger than 1 GB",
    });
  });
});

/**
 * Provider intent, bound to the configuration the run will actually use.
 *
 * The goal refire asks the same question before dispatching, but that answer
 * comes from a separate resolution — a credential revoked in between, or the
 * providerOverride block rewriting the set, would both leave the run on a
 * provider nobody chose. This is the rule that binds it.
 */
describe("provider intent is only enforced for subject-scoped callers", () => {
  const cfg = (p: string) => ({ [p]: { apiKey: "k", model: "m" } });

  it("refuses when the named provider is no longer resolved", () => {
    expect(
      refuseLostProviderIntent({ subjectScoped: true, intended: "claude", resolved: cfg("openai") }),
    ).toMatchObject({ status: 409 });
  });

  it("names the provider it refused on", () => {
    const r = refuseLostProviderIntent({ subjectScoped: true, intended: "claude", resolved: {} });
    expect(r?.error).toContain("claude");
  });

  it("allows it through when the provider IS resolved", () => {
    expect(
      refuseLostProviderIntent({ subjectScoped: true, intended: "claude", resolved: cfg("claude") }),
    ).toBeUndefined();
  });

  it("leaves every other caller alone, even with the provider missing", () => {
    // The opt-in is what makes this rule apply. Without it a dispatch naming an
    // unresolved provider keeps whatever behaviour it had.
    expect(
      refuseLostProviderIntent({ subjectScoped: false, intended: "claude", resolved: {} }),
    ).toBeUndefined();
  });

  it("has no intent to betray when the run named no provider", () => {
    for (const intended of [undefined, null, "", "   ", 7, {}]) {
      expect(refuseLostProviderIntent({ subjectScoped: true, intended, resolved: {} })).toBeUndefined();
    }
  });

  it("treats the keyless platform default as never a substitution", () => {
    expect(
      refuseLostProviderIntent({ subjectScoped: true, intended: "spaces", resolved: {} }),
    ).toBeUndefined();
  });

  it("refuses when nothing resolved at all", () => {
    expect(
      refuseLostProviderIntent({ subjectScoped: true, intended: "claude", resolved: undefined }),
    ).toMatchObject({ status: 409 });
  });
});
