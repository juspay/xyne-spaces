import { afterEach, describe, expect, it, vi } from "vitest";
import { useRuntimeTestKey } from "./runtime-test-key.js";
import { clawAuthHeaders, runTokenFor, withRunSessionToken } from "../src/run-credentials.js";

useRuntimeTestKey();

const claims = (h: Record<string, string>) =>
  JSON.parse(Buffer.from(h["x-service-assertion"]!.split(".")[1]!, "base64url").toString("utf8"));

describe("clawAuthHeaders", () => {
  it("signs as the runtime for claw-auth, bound to method + path, never a shared key", () => {
    const h = clawAuthHeaders("POST", "http://auth:3003/claw/api/v1/internal/connectors/available?x=1");
    expect(h["x-s2s-key"]).toBeUndefined();
    expect(h["x-user-id"]).toBeUndefined();
    expect(claims(h)).toMatchObject({ iss: "xyne-claw", aud: "xyne-claw-auth", htm: "POST", htu: "/claw/api/v1/internal/connectors/available" });
  });

  it("adds the current run's session token, and each call gets a fresh one-shot assertion", () => {
    withRunSessionToken("run-tok", () => {
      const a = clawAuthHeaders("GET", "http://auth/claw/api/v1/x");
      const b = clawAuthHeaders("GET", "http://auth/claw/api/v1/x");
      expect(a["x-session-token"]).toBe("run-tok");
      expect(claims(a).jti).not.toBe(claims(b).jti);
    });
    expect(clawAuthHeaders("GET", "http://auth/claw/api/v1/x")["x-session-token"]).toBeUndefined();
  });

  it("fails closed without a key: sends nothing instead of throwing", () => {
    const saved = process.env["CLAW_RUNTIME_PRIVATE_KEY"];
    delete process.env["CLAW_RUNTIME_PRIVATE_KEY"];
    try {
      expect(clawAuthHeaders("POST", "http://auth/claw/api/v1/x")).toEqual({});
    } finally {
      process.env["CLAW_RUNTIME_PRIVATE_KEY"] = saved;
    }
  });
});

describe("runTokenFor", () => {
  afterEach(() => vi.unstubAllGlobals());
  /** A token shaped as claw-auth mints one; only claw-auth checks its signature. */
  const tokenWith = (exp: number) => `${Buffer.from(JSON.stringify({ v: 1, sid: "s1", uid: "u1", exp })).toString("base64url")}.sig`;
  const inHours = (h: number) => Math.floor(Date.now() / 1000) + h * 3600;

  it("keeps a token with enough left, without asking claw-auth", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const tok = tokenWith(inHours(5));
    expect(await runTokenFor(tok, 3 * 3600)).toBe(tok);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks claw-auth for its own session's fresh token when it hasn't, signed with the old one", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ token: "fresh" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const tok = tokenWith(inHours(1));
    expect(await runTokenFor(tok, 3 * 3600)).toBe("fresh");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/claw\/api\/v1\/sessions\/s1\/run-token$/);
    expect((init.headers as Record<string, string>)["x-session-token"]).toBe(tok);
  });

  it("keeps its own token when claw-auth refuses or can't be reached", async () => {
    const tok = tokenWith(inHours(1));
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
    expect(await runTokenFor(tok, 3 * 3600)).toBe(tok);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("down"); }));
    expect(await runTokenFor(tok, 3 * 3600)).toBe(tok);
  });
});
