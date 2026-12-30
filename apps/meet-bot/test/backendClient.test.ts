import { describe, expect, it, vi } from "vitest";
import { backendClient, sessionCallbackUrl } from "../src/backendClient.js";

const config = { backendUrl: "https://backend.example/", callbackKey: "key" };
const session = { sessionId: "call-1", callbackToken: "tok" };
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("backendClient", () => {
  it("posts to the session's callback URL with both credentials, and follows no redirect with them", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => json(200, { success: true, leave: true }));
    const client = backendClient(config, session, fetchImpl as unknown as typeof fetch);
    expect(await client.reportStatus({ status: "in_call" })).toEqual({ leave: true });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://backend.example/internal/meet-bot/sessions/call-1/status");
    expect(init.headers).toMatchObject({ "x-meet-bot-key": "key", authorization: "Bearer tok" });
    expect(init.redirect).toBe("error");
  });

  it("gets the call's ticket for the relay, or fails", async () => {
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
      await expect(done).resolves.toEqual({ leave: false });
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
      await expect(done).resolves.toEqual({ leave: false });
      expect(fetchImpl).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("encodes the session id into the URL", () => {
    expect(sessionCallbackUrl("http://b", "a/b")).toBe("http://b/internal/meet-bot/sessions/a%2Fb");
  });
});
