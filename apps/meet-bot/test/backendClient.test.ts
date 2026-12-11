import { describe, expect, it, vi } from "vitest";
import { BackendError, backendClient, sessionCallbackUrl } from "../src/backendClient.js";

const config = { backendUrl: "https://backend.example/", apiKey: "key" };
const session = { sessionId: "call-1", callbackToken: "tok" };
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("backendClient", () => {
  it("posts to the session's callback URL with both credentials", async () => {
    const fetchImpl = vi.fn(async () => json(200, { livekitUrl: "wss://lk", token: "jwt" }));
    const client = backendClient(config, session, fetchImpl as unknown as typeof fetch);
    expect(await client.livekitCredentials({ key: "p1", name: "Ana" })).toEqual({ livekitUrl: "wss://lk", token: "jwt" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://backend.example/internal/meet-bot/sessions/call-1/livekit");
    expect(init.headers).toMatchObject({ "x-meet-bot-key": "key", authorization: "Bearer tok" });
    expect(JSON.parse(init.body as string)).toEqual({ speaker: { key: "p1", name: "Ana" } });
  });

  it("does not retry a 4xx", async () => {
    const fetchImpl = vi.fn(async () => json(403, { error: "not yours" }));
    const client = backendClient(config, session, fetchImpl as unknown as typeof fetch);
    await expect(client.reportStatus({ status: "joining" })).rejects.toMatchObject({ status: 403 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("retries server errors and network failures", async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi
        .fn()
        .mockRejectedValueOnce(new Error("ECONNRESET"))
        .mockResolvedValueOnce(json(502, {}))
        .mockResolvedValueOnce(json(200, { ok: true }));
      const client = backendClient(config, session, fetchImpl as unknown as typeof fetch);
      const done = client.reportStatus({ status: "in_call" });
      await vi.runAllTimersAsync();
      await expect(done).resolves.toBeUndefined();
      expect(fetchImpl).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects a LiveKit answer without credentials", async () => {
    const client = backendClient(config, session, (async () => json(200, {})) as unknown as typeof fetch);
    await expect(client.livekitCredentials()).rejects.toBeInstanceOf(BackendError);
  });

  it("encodes the session id into the URL", () => {
    expect(sessionCallbackUrl("http://b", "a/b")).toBe("http://b/internal/meet-bot/sessions/a%2Fb");
  });
});
