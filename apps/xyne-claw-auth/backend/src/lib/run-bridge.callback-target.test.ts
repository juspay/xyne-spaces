import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

const { finalize } = vi.hoisted(() => {
  process.env["ENCRYPTION_KEY"] ||= "00".repeat(32);
  return { finalize: vi.fn(async () => undefined) };
});

vi.mock("../db.js", () => ({ prisma: { agentRun: { findUnique: vi.fn(async () => null) } } }));
vi.mock("../repositories/index.js", () => ({
  agentRunRepository: { finalize, findBySessionId: vi.fn(async () => null) },
}));
vi.mock("../queue/run-recovery-worker.js", () => ({ handleRunCompletion: vi.fn(async () => undefined) }));
vi.mock("./claw-fetch.js", () => ({ fetchClawRunWithRetry: vi.fn() }));
vi.mock("./consume-claw-stream.js", () => ({ consumeAlreadyOpenStream: vi.fn() }));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock("./service-assertion.js", () => ({
  serviceAuthHeaders: (aud: string, method: string) => ({ "x-service-assertion": `test:${aud}:${method}` }),
}));
vi.mock("node:dns/promises", () => ({
  lookup: async () => [{ address: "93.184.216.34", family: 4 }],
}));
vi.mock("./reveal-answer.js", () => ({ storedAnswer: async (_sid: unknown, body: unknown) => body, revealForDelivery: async (_sid: unknown, body: unknown) => body }));
// claw-auth's own result function (routes/webhook.ts handleRunResult), as the run calls it.
const { results } = vi.hoisted(() => ({ results: [] as unknown[] }));
vi.mock("../routes/webhook.js", () => ({ handleRunResult: vi.fn(async (body: unknown) => { results.push(body); }) }));
// The run's principal, as its route's gate builds it (lib/run-callbacks.ts acts as it).
vi.mock("../acl/identity.js", () => ({
  runPrincipal: async (run: { sid: string; uid: string; aslug?: string }) =>
    ({ kind: "run", userId: run.uid, ids: [run.uid], orgId: "org-1", sessionId: run.sid, agentSlug: run.aslug }),
}));

import { CONFIG } from "../config.js";
import { mintSessionToken } from "./session-tokens.js";
import { postBrokenSseTerminalCallback } from "./run-bridge.js";

function headersOf(call: unknown[]): Record<string, string> {
  const init = call[1] as RequestInit;
  return (init.headers ?? {}) as Record<string, string>;
}

describe("run-bridge callback delivery — service assertion policy", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    finalize.mockClear();
    fetchMock = vi.fn(async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("calls claw-auth's own result function, as the run its token names, with no request", async () => {
    results.length = 0;
    await postBrokenSseTerminalCallback({
      callbackUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/result`,
      sessionId: "s1",
      sessionToken: mintSessionToken({ sessionId: "s1", userId: "user-1", agentSlug: "helper", ttlSeconds: 60 }),
      agentSlug: "helper",
      logPrefix: "test",
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(results).toEqual([{ agentSlug: "helper", sessionId: "s1", status: "failed", error: "sse stream broken" }]);
    expect(finalize).not.toHaveBeenCalled();
  });

  it("a token that isn't the run's is refused, and the run is finalized directly", async () => {
    results.length = 0;
    await postBrokenSseTerminalCallback({
      callbackUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/result`,
      sessionId: "s1",
      sessionToken: mintSessionToken({ sessionId: "other", userId: "user-1", ttlSeconds: 60 }),
      logPrefix: "test",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(results).toEqual([]);
    expect(finalize).toHaveBeenCalled();
  });

  it("never signs for a caller-supplied external callbackUrl", async () => {
    await postBrokenSseTerminalCallback({
      callbackUrl: "https://attacker.example.com/collect",
      sessionId: "s2",
      sessionToken: "run-hmac",
      logPrefix: "test",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const headers = headersOf(fetchMock.mock.calls[0]!);
    expect(headers["x-service-assertion"]).toBeUndefined();
    expect(headers["x-s2s-key"]).toBeUndefined();
    // The per-run HMAC token stays: it is bound to this session and is the
    // credential the receiver is meant to check.
    expect(headers["x-session-token"]).toBe("run-hmac");
  });

  it("refuses a callbackUrl aimed at a private address instead of dialling it", async () => {
    for (const url of [
      "http://169.254.169.254/latest/meta-data/",
      "http://10.1.2.3:6379/",
      "http://127.0.0.1:6379/",
    ]) {
      fetchMock.mockClear();
      finalize.mockClear();
      await postBrokenSseTerminalCallback({
        callbackUrl: url,
        sessionId: "s3",
        sessionToken: "run-hmac",
        logPrefix: "test",
      });
      expect(fetchMock, url).not.toHaveBeenCalled();
      // Delivery failed, so the run is finalized directly rather than left running.
      expect(finalize, url).toHaveBeenCalled();
    }
  });
});
