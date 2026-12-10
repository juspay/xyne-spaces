import { afterEach, describe, expect, it, vi } from "vitest";
import { AppTokenRouteError, appTokenPath, isAppToken, spacesFetch, spacesFetchBuffer, spacesFetchText } from "./xyne-spaces-client.js";
import { withCallEnv } from "./call-env.js";
import { setMcpServersHost, type McpServersHost } from "./spaces-tools/host.js";

// These tests cover the tool logic against a stubbed fetch; safe-fetch has its own tests.
vi.mock("./safe-fetch.js", () => {
  const pass = (url: string, init?: RequestInit) => fetch(url, init);
  return { safeFetch: pass, configuredFetch: pass, connectionFetch: pass };
});

const jwt = (claims: Record<string, unknown>) => ["e30", Buffer.from(JSON.stringify(claims)).toString("base64url"), "sig"].join(".");
const APP = jwt({ appId: "app-1", userId: "bot-1" });
const USER = jwt({ sub: "user-1", workspaceId: "ws-1" });
const base = { baseUrl: "http://spaces" };

type Call = { url: string; method?: string | undefined; headers: Record<string, string>; body?: unknown };
function stubFetch(status = 200, body: unknown = { ok: true }): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method, headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body });
      return new Response(JSON.stringify(body), { status });
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("app tokens", () => {
  it("tells an app token from a user token", () => {
    expect(isAppToken(APP)).toBe(true);
    expect(isAppToken(USER)).toBe(false);
  });

  it("go as a Bearer token, never as the user session cookie", async () => {
    const calls = stubFetch();
    await spacesFetch("/api/tickets/claw", { method: "POST", body: "{}" }, { ...base, token: APP, workspaceId: "ws-1" });
    expect(calls[0]!.url).toBe("http://spaces/api/tickets/claw");
    expect(calls[0]!.headers["Authorization"]).toBe(`Bearer ${APP}`);
    expect(calls[0]!.headers["Cookie"]).toBeUndefined();
  });

  it("use the app route where Spaces has one", () => {
    expect(appTokenPath("/api/attachments/att-1/download")).toBe("/api/apps/files/download/att-1");
    expect(appTokenPath("/api/email/conv-1/reply")).toBe("/api/apps/email/conv-1/reply");
    expect(appTokenPath("/api/tickets/XYNE-1")).toBe("/api/tickets/claw/XYNE-1");
    expect(appTokenPath("/api/tickets/claw")).toBe("/api/tickets/claw");
    expect(appTokenPath("/api/memory/claw/search")).toBe("/api/memory/claw/search");
    expect(appTokenPath("/api/apps/chat/postMessage")).toBe("/api/apps/chat/postMessage");
  });

  it("are refused, before any request, on routes that read only a user's session", async () => {
    const calls = stubFetch();
    for (const path of ["/api/automations", "/api/collections/accessible?x=1", "/api/sdlc/claw/links", "/api/auth/me", "/api/users"]) {
      await expect(spacesFetch(path, undefined, { ...base, token: APP })).rejects.toBeInstanceOf(AppTokenRouteError);
    }
    await expect(spacesFetchText("/api/automations/claw/agents", { ...base, token: APP })).rejects.toThrow(/accepts only a user's session/);
    expect(calls).toHaveLength(0);
  });

  it("download attachments from the app route", async () => {
    const calls = stubFetch();
    await spacesFetchBuffer("/api/attachments/att-1/download", { ...base, token: APP });
    expect(calls[0]!.url).toBe("http://spaces/api/apps/files/download/att-1");
    expect(calls[0]!.headers["Authorization"]).toBe(`Bearer ${APP}`);
  });

  it("do not fall back from a /claw route to its user-only twin", async () => {
    const calls = stubFetch(404, { error: "nope" });
    await expect(spacesFetch("/api/tickets/claw", undefined, { ...base, token: APP })).rejects.toThrow(/404/);
    expect(calls.map((c) => c.url)).toEqual(["http://spaces/api/tickets/claw"]);
  });
});

describe("user tokens", () => {
  it("go in the workspace session cookie, on any route", async () => {
    const calls = stubFetch();
    await spacesFetch("/api/automations", undefined, { ...base, token: USER, sessionId: "s-1", workspaceId: "ws-1" });
    expect(calls[0]!.url).toBe("http://spaces/api/automations");
    expect(calls[0]!.headers["Authorization"]).toBeUndefined();
    expect(calls[0]!.headers["Cookie"]).toContain(`xyne_ws_ws-1_token=${USER}`);
  });

  it("fall back from a /claw route to its session twin, except on the typed reads", async () => {
    const calls = stubFetch(404, { error: "nope" });
    const auth = { ...base, token: USER, sessionId: "s-1", workspaceId: "ws-1" };
    await expect(spacesFetch("/api/memory/claw/search", { method: "POST", body: "{}" }, auth)).rejects.toThrow(/404/);
    await expect(spacesFetch("/api/messages/claw/m-1", undefined, auth, { sessionFallback: false })).rejects.toThrow(/404/);
    expect(calls.map((c) => c.url)).toEqual([
      "http://spaces/api/memory/claw/search",
      "http://spaces/api/memory/search",
      "http://spaces/api/messages/claw/m-1",
    ]);
  });
});

describe("Claw user calls", () => {
  const USER_JWT = "user.jwt.token";
  const env = { XYNE_SPACES_URL: "http://spaces", XYNE_SPACES_AGENT_TOKEN: "agent-tok", XYNE_SPACES_WORKSPACE_ID: "ws-1", XYNE_SPACES_TRANSIT_LANE: "3" };
  const asUser = { ...env, XYNE_SPACES_CLAW_USER_TOKEN: USER_JWT };
  const sealed: unknown[][] = [];
  const host = (seal?: McpServersHost["sealClawUserEnvelope"]) =>
    setMcpServersHost({
      getWorkspaceIdForUser: async () => null,
      runtimeAuthHeaders: () => null,
      canvas: async () => null,
      ...(seal ? { sealClawUserEnvelope: seal } : {}),
    });
  const seal = async (...args: unknown[]) => `ENC:v1|tk-1|env-${sealed.push(args)}`;
  afterEach(() => {
    setMcpServersHost(null);
    sealed.length = 0;
  });

  it("send a JSON body as the envelope's payload, to the user route, with no other credential", async () => {
    host(seal);
    const calls = stubFetch();
    await withCallEnv(asUser, () => spacesFetch("/api/tickets/claw", { method: "POST", body: JSON.stringify({ model: "ticket" }) }));
    expect(calls[0]!.url).toBe("http://spaces/internal/claw/user/tickets");
    expect(JSON.parse(calls[0]!.body as string)).toEqual({ envelope: "ENC:v1|tk-1|env-1" });
    expect(sealed).toEqual([[USER_JWT, { model: "ticket" }]]);
    expect(calls[0]!.headers).toEqual({ "x-workspace-id": "ws-1", "Content-Type": "application/json" });
  });

  it("send the envelope in a header when there is no JSON body, query kept, one envelope per call", async () => {
    host(seal);
    const calls = stubFetch();
    await withCallEnv(asUser, async () => {
      await spacesFetch("/api/vespaSearch/claw?q=a%20b&limit=2");
      await spacesFetchBuffer("/api/tickets/claw/XYNE-1/file");
      await spacesFetchText("/api/automations/claw/agents");
    });
    expect(calls.map((c) => c.url)).toEqual([
      "http://spaces/internal/claw/user/vespaSearch?q=a%20b&limit=2",
      "http://spaces/internal/claw/user/tickets/XYNE-1/file",
      "http://spaces/internal/claw/user/automations/agents",
    ]);
    expect(sealed).toEqual([[USER_JWT], [USER_JWT], [USER_JWT]]);
    expect(calls.map((c) => c.headers["x-xyne-claw-envelope"])).toEqual(["ENC:v1|tk-1|env-1", "ENC:v1|tk-1|env-2", "ENC:v1|tk-1|env-3"]);
    expect(calls.every((c) => !c.headers["Authorization"] && !c.headers["x-claw-transit-lane"] && c.body === undefined)).toBe(true);
  });

  it("leave other routes, and calls without a user token or a sealer, as before", async () => {
    const calls = stubFetch();
    host(seal);
    await withCallEnv(asUser, () => spacesFetch("/api/apps/chat/postMessage", { method: "POST", body: "{}" }));
    await withCallEnv(env, () => spacesFetch("/api/tickets/claw", { method: "POST", body: "{}" }));
    // Another identity named by the caller keeps it.
    await withCallEnv(asUser, () => spacesFetch("/api/tickets/claw", { method: "POST", body: "{}" }, { ...base, token: APP }));
    // Outside the data plane's lane: nobody could open this door's answer.
    await withCallEnv({ ...asUser, XYNE_SPACES_TRANSIT_LANE: "" }, () => spacesFetch("/api/tickets/claw", { method: "POST", body: "{}" }));
    host();
    await withCallEnv(asUser, () => spacesFetch("/api/tickets/claw", { method: "POST", body: "{}" }));
    expect(sealed).toHaveLength(0);
    expect(calls.map((c) => [c.url, c.headers["Authorization"], c.body])).toEqual([
      ["http://spaces/api/apps/chat/postMessage", "Bearer agent-tok", "{}"],
      ["http://spaces/api/tickets/claw", "Bearer agent-tok", "{}"],
      ["http://spaces/api/tickets/claw", `Bearer ${APP}`, "{}"],
      ["http://spaces/api/tickets/claw", "Bearer agent-tok", "{}"],
      ["http://spaces/api/tickets/claw", "Bearer agent-tok", "{}"],
    ]);
    expect(calls[1]!.headers["x-claw-transit-lane"]).toBe("3");
  });

  it("fail, without the token, when the envelope can't be sealed", async () => {
    host(async (jwt) => {
      throw new Error(`data plane 503 for ${jwt}`);
    });
    const calls = stubFetch();
    const err = await withCallEnv(asUser, () => spacesFetch("/api/tickets/claw", { method: "POST", body: "{}" })).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/could not be sealed \(data plane 503 for \[token\]\)/);
    expect((err as Error).message).not.toContain(USER_JWT);
    expect(calls).toHaveLength(0);
  });
});
