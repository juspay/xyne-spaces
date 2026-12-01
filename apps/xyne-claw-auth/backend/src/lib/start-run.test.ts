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

const { startRun } = await import("./start-run.js");

describe("startRun validation failures", () => {
  const input = (body: Record<string, unknown>) => ({
    body,
    isInternalRun: true,
    isInternalS2SCaller: true,
    wantsSse: false,
  });

  it("returns ok:false with today's 400 for a missing task instead of throwing", async () => {
    const result = await startRun(input({ userId: "u1" }), {});

    expect(result).toEqual({
      ok: false,
      status: 400,
      error: "task is required and must be a non-empty string",
    });
  });

  it("returns ok:false with today's 400 for a blank task", async () => {
    const result = await startRun(input({ userId: "u1", task: "   " }), {});

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(400);
    expect(result.error).toBe("task is required and must be a non-empty string");
  });

  it("returns ok:false with today's 400 for a non-string callbackUrl", async () => {
    const result = await startRun(input({ userId: "u1", task: "hi", callbackUrl: 7 }), {});

    expect(result).toEqual({
      ok: false,
      status: 400,
      error: "callbackUrl must be a string",
    });
  });

  it("returns ok:false with today's 400 for a malformed recordingRefs field", async () => {
    const result = await startRun(
      input({ userId: "u1", task: "hi", recordingRefs: "not-an-array" }),
      {},
    );

    expect(result).toEqual({
      ok: false,
      status: 400,
      error:
        "recordingRefs must contain at most four valid video references, each no larger than 1 GB",
    });
  });

  it("returns ok:false with today's 403 when a service token lacks runs:write", async () => {
    const result = await startRun(input({ userId: "u1", task: "hi" }), {
      serviceToken: {
        client: "service",
        scopes: ["agent:assistant"],
      } as never,
    });

    expect(result).toEqual({
      ok: false,
      status: 403,
      error: "This token does not have the runs:write scope",
    });
  });
});

describe("mintRunContext — pre-minted session ids (automation relies on this)", () => {
  it("honours a caller-supplied sessionId for an internal run", async () => {
    const { mintRunContext } = await import("./start-run.js");
    const out = mintRunContext({ sessionId: "sess-from-automation" }, true);
    expect(out.sessionId).toBe("sess-from-automation");
    expect(out.internalSessionId).toBe("sess-from-automation");
  });

  it("mints a fresh id when the internal caller supplies none", async () => {
    const { mintRunContext } = await import("./start-run.js");
    const out = mintRunContext({}, true);
    expect(out.sessionId).toBeTruthy();
    expect(out.internalSessionId).toBeUndefined();
  });

  it("refuses a malformed pre-minted id and mints instead", async () => {
    const { mintRunContext } = await import("./start-run.js");
    for (const bad of ["has spaces", "has/slash", "x".repeat(129), ""]) {
      const out = mintRunContext({ sessionId: bad }, true);
      expect(out.sessionId).not.toBe(bad);
      expect(out.internalSessionId).toBeUndefined();
    }
  });

  it("ignores a caller-supplied id when the run is NOT internal", async () => {
    const { mintRunContext } = await import("./start-run.js");
    const out = mintRunContext({ sessionId: "sess-from-automation" }, false);
    expect(out.sessionId).not.toBe("sess-from-automation");
    expect(out.internalSessionId).toBeUndefined();
  });
});

describe("shouldRunOwnershipBackstop — bodyTrust and the skip are now independent", () => {
  const base = {
    authenticatedUserId: "u-1",
    isServiceTokenCaller: false,
    skipOwnershipBackstop: false,
    eventType: "USER_MENTIONED",
    hasConversation: true,
  };

  it("runs the backstop for an ordinary authenticated caller", async () => {
    const { shouldRunOwnershipBackstop } = await import("./start-run.js");
    expect(shouldRunOwnershipBackstop(base)).toBe(true);
  });

  // The whole point of the split: holding body-field privileges must not
  // silently stop conversation access being validated.
  it("still runs the backstop when the caller has bodyTrust but not the skip", async () => {
    const { shouldRunOwnershipBackstop } = await import("./start-run.js");
    expect(shouldRunOwnershipBackstop({ ...base, skipOwnershipBackstop: false })).toBe(true);
  });

  it("skips when the caller is explicitly granted the skip", async () => {
    const { shouldRunOwnershipBackstop } = await import("./start-run.js");
    expect(shouldRunOwnershipBackstop({ ...base, skipOwnershipBackstop: true })).toBe(false);
  });

  it("skips for automation and scheduled events regardless of the flag", async () => {
    const { shouldRunOwnershipBackstop } = await import("./start-run.js");
    for (const eventType of ["automation", "scheduled_job"]) {
      expect(shouldRunOwnershipBackstop({ ...base, eventType })).toBe(false);
    }
  });

  it("skips when there is no authenticated user, no conversation, or a service token", async () => {
    const { shouldRunOwnershipBackstop } = await import("./start-run.js");
    expect(shouldRunOwnershipBackstop({ ...base, authenticatedUserId: undefined })).toBe(false);
    expect(shouldRunOwnershipBackstop({ ...base, hasConversation: false })).toBe(false);
    expect(shouldRunOwnershipBackstop({ ...base, isServiceTokenCaller: true })).toBe(false);
  });

  // The automation actor's real shape: body privileges, no skip flag, and the
  // skip arriving from eventType instead.
  it("automation's shape — skip comes from eventType, not from the flag", async () => {
    const { shouldRunOwnershipBackstop } = await import("./start-run.js");
    const automation = { ...base, skipOwnershipBackstop: false, eventType: "automation" };
    expect(shouldRunOwnershipBackstop(automation)).toBe(false);
    // and if it ever stopped setting that eventType, it starts being checked
    expect(shouldRunOwnershipBackstop({ ...automation, eventType: "USER_MENTIONED" })).toBe(true);
  });
});
