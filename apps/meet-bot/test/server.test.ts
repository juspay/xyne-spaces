import { type AddressInfo, connect } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBotServer, type RunningSession } from "../src/server.js";
import type { SessionRequest, SessionStatus } from "../src/session.js";

class FakeSession implements RunningSession {
  status: SessionStatus = "joining";
  cancelled = false;
  constructor(
    readonly request: SessionRequest,
    readonly callbackToken: string,
  ) {}
  get isActive() {
    return !this.cancelled;
  }
  private end = () => {};
  run() {
    return new Promise<void>((resolve) => (this.end = resolve));
  }
  cancel() {
    this.cancelled = true;
    this.end();
  }
}

const started: FakeSession[] = [];
let close: (() => void) | null = null;

async function startServer(): Promise<string> {
  const server = createBotServer({ apiKey: "secret", maxConcurrentSessions: 1 }, (request, callbackToken) => {
    const session = new FakeSession(request, callbackToken);
    started.push(session);
    return session;
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  close = () => server.close();
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const body = { sessionId: "call-1", meetingUrl: "https://meet.google.com/abc-defg-hij", callbackToken: "tok" };

function post(base: string, payload: unknown, key = "secret") {
  return fetch(`${base}/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-meet-bot-key": key },
    body: JSON.stringify(payload),
  });
}

afterEach(() => {
  close?.();
  started.length = 0;
});

describe("bot server", () => {
  it("serves health without a key but nothing else", async () => {
    const base = await startServer();
    expect((await fetch(`${base}/health`)).status).toBe(200);
    expect((await post(base, body, "wrong")).status).toBe(401);
    expect((await fetch(`${base}/sessions/call-1`)).status).toBe(401);
    expect(started).toHaveLength(0);
  });

  it("starts a session with a normalised Meet link and its callback token", async () => {
    const base = await startServer();
    const response = await post(base, { ...body, meetingUrl: "meet.google.com/ABC-defg-hij?x=1" });
    expect(response.status).toBe(202);
    expect(started[0]?.request).toEqual({ sessionId: "call-1", meetingUrl: "https://meet.google.com/abc-defg-hij" });
    expect(started[0]?.callbackToken).toBe("tok");
  });

  it("validates the request", async () => {
    const base = await startServer();
    expect((await post(base, { ...body, meetingUrl: "https://zoom.us/j/1" })).status).toBe(400);
    expect((await post(base, { ...body, sessionId: "../x" })).status).toBe(400);
    expect((await post(base, { ...body, callbackToken: "" })).status).toBe(400);
    expect((await post(base, "[]")).status).toBe(400);
    expect(started).toHaveLength(0);
  });

  it("refuses a duplicate session and enforces capacity", async () => {
    const base = await startServer();
    expect((await post(base, body)).status).toBe(202);
    expect((await post(base, body)).status).toBe(409);
    expect((await post(base, { ...body, sessionId: "call-2" })).status).toBe(503);
  });

  it("has room again once a session is over", async () => {
    const base = await startServer();
    await post(base, body);
    started[0]!.cancel();
    await vi.waitFor(async () => expect(await (await fetch(`${base}/health`)).json()).toMatchObject({ activeSessions: 0 }));
    expect((await post(base, { ...body, sessionId: "call-2" })).status).toBe(202);
  });

  it("survives a path that isn't one", async () => {
    const base = await startServer();
    const answer = await new Promise<string>((resolve, reject) => {
      const socket = connect(Number(new URL(base).port), "127.0.0.1", () => {
        socket.write("GET // HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
      });
      let text = "";
      socket.on("data", (data) => (text += data.toString()));
      socket.on("end", () => resolve(text));
      socket.on("error", reject);
    });
    expect(answer).toMatch(/^HTTP\/1.1 401/);
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });
});
