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

const { startRun, sealedTaskRefusal } = await import("./start-run.js");
const { DataPlaneError } = await import("./data-plane.js");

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

describe("a turn whose task the browser sealed", () => {
  const box = { keyId: "intake-1.0a1b2c3d", epk: "epk", sealed: "c2VhbGVk" };

  it("needs no task text: the box stands in for it", async () => {
    const body = { userId: "u1" };
    const plain = await startRun({ body, isInternalRun: true, wantsSse: false });
    expect(plain).toMatchObject({ ok: false, status: 400, error: "task is required and must be a non-empty string" });

    const sealed = await startRun({ body, isInternalRun: true, wantsSse: false, browser: { signed: { sealedTask: box } } });
    expect(sealed.ok).toBe(false);
    if (sealed.ok) return;
    expect(sealed.error).not.toBe("task is required and must be a non-empty string");
  });

  it("a signed message is not a sealed task: the task is still required", async () => {
    const result = await startRun({ body: { userId: "u1" }, isInternalRun: true, wantsSse: false, browser: { signed: { message: "msg-1" } } });
    expect(result).toMatchObject({ ok: false, status: 400, error: "task is required and must be a non-empty string" });
  });

  it("names the data plane's refusals of a sealed task for the browser to answer", () => {
    const refused = (status: number, reason: string) => sealedTaskRefusal(new DataPlaneError(status, `data plane /v1/runs/start ${status}: ${reason}`, reason));
    expect(refused(409, "intake-key-changed")).toEqual({ status: 409, error: "intake-key-changed" });
    for (const reason of ["signature-wrong-intake-key", "signature-wrong-task", "signature-wrong-title"]) {
      expect(refused(403, reason)).toEqual({ status: 403, error: "task-seal-refused" });
    }
  });

  it("leaves every other refusal to its own answer", () => {
    const refused = (status: number, reason?: string) => sealedTaskRefusal(new DataPlaneError(status, `data plane /v1/runs/start ${status}: ${reason ?? "unknown"}`, reason));
    expect(refused(403, "device-signature-required")).toBeUndefined();
    expect(refused(403, "signature-wrong-transit-key")).toBeUndefined();
    expect(refused(400, "sealed-does-not-open")).toBeUndefined();
    expect(refused(503, "intake-not-configured")).toBeUndefined();
    expect(refused(403, "intake-key-changed")).toBeUndefined();
    expect(refused(400)).toBeUndefined();
    expect(sealedTaskRefusal(new Error("data plane /v1/runs/start 403: signature-wrong-task"))).toBeUndefined();
  });
});
