import { describe, expect, it, vi } from "vitest";
import { BackendError, backendClient, sessionCallbackUrl } from "../src/backendClient.js";
import { transitKey } from "../src/callKey.js";
import { sealLikeBackend, transitFixture } from "./callKeyFixtures.js";

const config = { backendUrl: "https://backend.example/", apiKey: "key", transit: null };
const session = { sessionId: "call-1", callbackToken: "tok" };
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("backendClient", () => {
  it("posts to the session's callback URL with both credentials, and opens the call key it gets", async () => {
    // The backend seals a derived key to the one-time key the request carries.
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      const { publicKey } = JSON.parse(init.body as string) as { publicKey: string };
      return json(200, { livekitUrl: "wss://lk", token: "jwt", encrypted: true, sealedKey: sealLikeBackend("call-1", "k1", publicKey) });
    });
    const client = backendClient(config, session, fetchImpl as unknown as typeof fetch);
    expect(await client.livekitCredentials({ key: "p1", name: "Ana" })).toEqual({ livekitUrl: "wss://lk", token: "jwt", callKey: "k1" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://backend.example/internal/meet-bot/sessions/call-1/livekit");
    expect(init.headers).toMatchObject({ "x-meet-bot-key": "key", authorization: "Bearer tok" });
    const sent = JSON.parse(init.body as string);
    expect(sent).toEqual({ speaker: { key: "p1", name: "Ana" }, publicKey: expect.stringMatching(/^[A-Za-z0-9+/]{43}=$/) });
    // A fresh one-time key on every request.
    await client.livekitCredentials();
    const second = JSON.parse((fetchImpl.mock.calls[1] as unknown as [string, RequestInit])[1].body as string);
    expect(second.publicKey).not.toBe(sent.publicKey);
  });

  it("names its transit key version and opens a service-issued key with it", async () => {
    const fixture = transitFixture(1, 5);
    const transit = transitKey(fixture.clientKey, fixture.serverKeys);
    const fetchImpl = vi.fn(async () =>
      json(200, { livekitUrl: "wss://lk", token: "jwt", encrypted: true, encryptedKey: fixture.encrypt(JSON.stringify({ callId: "call-1", key: "svc" })) }),
    );
    const client = backendClient({ ...config, transit }, session, fetchImpl as unknown as typeof fetch);
    expect((await client.livekitCredentials()).callKey).toBe("svc");
    expect(JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toMatchObject({ transitKeyVersion: 5 });
  });

  it("refuses credentials that come without the call key", async () => {
    const client = backendClient(config, session, (async () => json(200, { livekitUrl: "wss://lk", token: "jwt" })) as unknown as typeof fetch);
    await expect(client.livekitCredentials()).rejects.toThrow(/not end-to-end encrypted/);
  });

  it("gets the call's ticket for the gateway, or fails", async () => {
    const answers = [json(200, { success: true, ticket: "sealed" }), json(200, { success: true })];
    const fetchImpl = vi.fn(async (_url: string) => answers.shift()!);
    const client = backendClient(config, session, fetchImpl as unknown as typeof fetch);
    expect(await client.meetTicket()).toBe("sealed");
    expect(fetchImpl.mock.calls[0]![0]).toBe("https://backend.example/internal/meet-bot/sessions/call-1/relay");
    await expect(client.meetTicket()).rejects.toThrow(/no ticket/);
  });

  it("does not retry a 4xx other than 403", async () => {
    const fetchImpl = vi.fn(async () => json(400, { error: "Validation error" }));
    const client = backendClient(config, session, fetchImpl as unknown as typeof fetch);
    await expect(client.reportStatus({ status: "joining" })).rejects.toMatchObject({ status: 400 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("retries a 403 for a few seconds: the answering backend may not know the session yet", async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(json(403, { error: "forbidden" }))
        .mockResolvedValueOnce(json(403, { error: "forbidden" }))
        .mockResolvedValueOnce(json(200, { ok: true }));
      const client = backendClient(config, session, fetchImpl as unknown as typeof fetch);
      const done = client.reportStatus({ status: "joining" });
      await vi.runAllTimersAsync();
      await expect(done).resolves.toBeUndefined();
      expect(fetchImpl).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up on a 403 that doesn't clear", async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn(async () => json(403, { error: "forbidden" }));
      const client = backendClient(config, session, fetchImpl as unknown as typeof fetch);
      const done = client.reportStatus({ status: "joining" });
      const settled = expect(done).rejects.toMatchObject({ status: 403 });
      await vi.runAllTimersAsync();
      await settled;
      expect(fetchImpl).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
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
