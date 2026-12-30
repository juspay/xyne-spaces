import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../config.js", () => ({
  CONFIG: {
    selfUrl: "https://auth.example.com",
    internalUrl: "http://auth.internal:3003",
    xyneClawUrl: "http://claw.internal:3002",
    spacesInternalUrl: "http://xyne-backend.xyne-apps.svc.cluster.local",
    spacesBackendUrl: "https://spaces.example.com/",
    encryptionKey: Buffer.alloc(32, 9),
  },
}));

const logger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock("../../logger.js", () => ({ createLogger: () => logger }));

import {
  isAllowedExternalCallbackUrl,
  isInternalCallbackOrigin,
  sendExternalResultCallback,
  sendStoredExternalResultCallback,
} from "./delivery.js";
import { encryptSurfaceSecret } from "../../lib/surface-resolver.js";

// The network is the stubbed global fetch here; the SSRF helpers hand straight to it
// (their own policy is covered in lib/safe-fetch.test.ts).
vi.mock("../../lib/safe-fetch.js", async (importOriginal) => {
  const passThrough = (url: string | URL, init?: RequestInit) => fetch(String(url), init);
  return {
    ...(await importOriginal<typeof import("../../lib/safe-fetch.js")>()),
    safeFetch: passThrough,
    internalFetch: passThrough,
    callbackFetch: passThrough,
  };
});

describe("isInternalCallbackOrigin", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("matches the configured claw-auth, claw and Spaces origins, whatever the path", () => {
    for (const url of [
      "https://auth.example.com/claw/result",
      "http://auth.internal:3003/callback",
      "http://claw.internal:3002/result",
      "http://xyne-backend.xyne-apps.svc.cluster.local/api/internal/automations/claw-callback/x/y",
      "https://spaces.example.com/api/agent/result",
    ]) expect(isInternalCallbackOrigin(url), url).toBe(true);
  });

  it("matches no other host, in the cluster or outside", () => {
    for (const url of [
      "http://xyne-backend-02.xyne-apps.svc.cluster.local/callback",
      "http://xyne-backend.xyne-apps.svc.cluster.local:9000/callback",
      "http://redis.xyne-claw.svc/callback",
      "http://10.4.2.9:3001/callback",
      "https://auth.example.com.other.test/result",
      "https://integrator.example/result",
      "not a URL",
    ]) expect(isInternalCallbackOrigin(url), url).toBe(false);
  });

  it("matches a further origin named in CLUSTER_CALLBACK_ORIGINS", () => {
    vi.stubEnv("CLUSTER_CALLBACK_ORIGINS", "http://other.svc, http://xyne-backend-02.xyne-apps.svc.cluster.local");
    expect(isInternalCallbackOrigin("http://xyne-backend-02.xyne-apps.svc.cluster.local/callback")).toBe(true);
  });

  it("matches localhost only in development", () => {
    expect(isInternalCallbackOrigin("http://localhost:9999/result")).toBe(false);
    vi.stubEnv("NODE_ENV", "development");
    expect(isInternalCallbackOrigin("http://127.0.0.1:9999/result")).toBe(true);
    expect(isInternalCallbackOrigin("http://[::1]:9999/result")).toBe(true);
  });
});

describe("external result delivery", () => {
  beforeEach(() => {
    logger.info.mockClear();
    logger.warn.mockClear();
    logger.error.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("signs the time and the exact raw body with the caller secret, and sends no secret", async () => {
    const fetchMock = vi.fn(async (_input: Parameters<typeof fetch>[0], _init?: RequestInit) => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(sendExternalResultCallback(
      { url: "https://93.184.216.34/callback", secret: "caller-secret" },
      { sessionId: "session-1", status: "completed", result: "done" },
    )).resolves.toBe("delivered");

    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(init.redirect).toBe("manual");
    const rawBody = init.body as string;
    const headers = init.headers as Record<string, string>;
    expect(JSON.parse(rawBody)).toEqual({ sessionId: "session-1", status: "completed", result: "done" });
    const timestamp = headers["x-claw-timestamp"]!;
    expect(Math.abs(Date.now() / 1000 - Number(timestamp))).toBeLessThan(5);
    expect(headers["x-claw-signature"]).toBe(
      `sha256=${createHmac("sha256", "caller-secret").update(`${timestamp}.${rawBody}`).digest("hex")}`,
    );
    expect(JSON.stringify(init)).not.toMatch(/caller-secret|internal-claw-auth-key|x-s2s-key/);
  });

  it("decrypts the stored secret in the result-endpoint adapter before forwarding", async () => {
    const fetchMock = vi.fn(async (_input: Parameters<typeof fetch>[0], _init?: RequestInit) => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(sendStoredExternalResultCallback(
      {
        url: "https://93.184.216.34/callback",
        encryptedSecret: encryptSurfaceSecret("stored-caller-secret"),
      },
      { sessionId: "session-stored", status: "failed", result: "", error: "agent failed" },
    )).resolves.toBe("delivered");

    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(headers["x-claw-signature"]).toBe(
      `sha256=${createHmac("sha256", "stored-caller-secret").update(`${headers["x-claw-timestamp"]}.${init.body as string}`).digest("hex")}`,
    );
    expect(JSON.stringify(init)).not.toMatch(/stored-caller-secret|internal-claw-auth-key/);
  });

  it("retries a 500 once and then succeeds", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("no", { status: 500 }))
      .mockResolvedValueOnce(new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const delivery = sendExternalResultCallback(
      { url: "https://93.184.216.34/callback" },
      { sessionId: "session-2", status: "completed", result: "done" },
    );
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(delivery).resolves.toBe("delivered");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("refuses metadata and link-local callback targets without fetching", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    expect(isAllowedExternalCallbackUrl("https://metadata.google.internal/computeMetadata/v1")).toBe(false);
    expect(isAllowedExternalCallbackUrl("http://169.254.169.254/latest/meta-data")).toBe(false);
    expect(isAllowedExternalCallbackUrl("file:///tmp/result")).toBe(false);
    expect(isAllowedExternalCallbackUrl("http://integrator.example/result")).toBe(false);
    expect(isAllowedExternalCallbackUrl("https://integrator.example/result")).toBe(true);
    await expect(sendExternalResultCallback(
      { url: "http://169.254.169.254/latest/meta-data" },
      { sessionId: "session-3", status: "failed", result: "", error: "failed" },
    )).resolves.toBe("refused");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
