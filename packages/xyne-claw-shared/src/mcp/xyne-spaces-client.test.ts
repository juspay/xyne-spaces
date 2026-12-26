import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appFetch, appFetchBuffer, AppTokenRouteError, appTokenPath, isAppToken, recordedHostOp, runWithSpacesRecord, SpacesApiError, spacesFetch, spacesFetchBuffer, spacesNow } from "./xyne-spaces-client.js";
import { withCallEnv } from "./call-env.js";
import type { SpacesCall, SpacesNeeds } from "./protocol.js";
import { callSpacesTool } from "./spaces-tools/servers.js";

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
function stubFetch(status = 200, body: unknown = { ok: true }, answer?: (c: Call) => Response | Promise<Response>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const call = { url, method: init?.method, headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body };
      calls.push(call);
      return answer ? answer(call) : new Response(JSON.stringify(body), { status });
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

const TOK = "ENC:v1|tk-1|QUJD";
const empty = () => ({ gets: [], bodies: [], host: [] });
const spaces = (over: Partial<SpacesCall> = {}): SpacesCall => ({ round: 1, lane: "3", opened: {}, sealed: {}, record: empty(), ...over });
const needsOf = (r: { needs: SpacesNeeds } | { result: unknown }): SpacesNeeds => {
  if (!("needs" in r)) throw new Error("expected needs");
  return r.needs;
};
/** The next round: the record grown by this round's entries. */
const next = (prev: SpacesCall, r: { needs: SpacesNeeds } | { result: unknown }, over: Partial<SpacesCall> = {}): SpacesCall => {
  const { record } = needsOf(r);
  const grown = { gets: [...prev.record.gets, ...record.gets], bodies: [...prev.record.bodies, ...record.bodies], host: [...prev.record.host, ...record.host] };
  return { ...prev, round: prev.round + 1, record: grown, ...over };
};
const dig = (method: string, path: string, body = "{}") => createHash("sha256").update(`${method} ${path}\n${body}`).digest("base64url");
const run = <T>(env: Record<string, string>, sp: SpacesCall, fn: () => Promise<T>) => withCallEnv(env, () => runWithSpacesRecord(sp, fn));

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
    for (const path of ["/api/automations", "/api/collections/accessible?x=1", "/api/sdlc/claw/links", "/api/auth/me", "/api/users", "/api/automations/claw/agents"]) {
      await expect(spacesFetch(path, undefined, { ...base, token: APP })).rejects.toBeInstanceOf(AppTokenRouteError);
    }
    for (const path of ["/api/apps/../users", "/api/tickets/claw/%2e%2e/%2e%2e/users"]) {
      await expect(spacesFetch(path, undefined, { ...base, token: APP })).rejects.toThrow("Not a Spaces route");
    }
    expect(calls).toHaveLength(0);
  });

  it("download attachments from the app route", async () => {
    const calls = stubFetch();
    await spacesFetchBuffer("/api/attachments/att-1/download", { ...base, token: APP });
    expect(calls[0]!.url).toBe("http://spaces/api/apps/files/download/att-1");
    expect(calls[0]!.headers["Authorization"]).toBe(`Bearer ${APP}`);
  });

  it("call app routes only", async () => {
    const calls = stubFetch();
    const auth = { ...base, token: APP };
    await appFetch("/chat/postMessage", { method: "POST", body: "{}" }, auth);
    expect(calls.map((c) => c.url)).toEqual(["http://spaces/api/apps/chat/postMessage"]);
    expect((await appFetchBuffer("/files/download/att-1", auth)).buffer.toString()).toBe('{"ok":true}');
    expect(calls.at(-1)!.url).toBe("http://spaces/api/apps/files/download/att-1");
    for (const path of ["/channel/../../tickets/t1", "/channel/%2e%2e/%2E%2e/tickets/t1", "/..\\tickets"]) {
      await expect(appFetch(path, undefined, auth)).rejects.toThrow("Not a Spaces route");
      await expect(appFetchBuffer(path, auth)).rejects.toThrow("Not a Spaces route");
    }
    expect(calls).toHaveLength(2);
  });

  it("send a path as written, with any credential", async () => {
    const calls = stubFetch();
    for (const token of [USER, APP]) {
      const auth = { ...base, token };
      for (const id of ["..", ".", "%2e%2E", ".\t."]) {
        await expect(spacesFetch(`/api/tickets/${id}`, undefined, auth)).rejects.toThrow(/Not a Spaces route/);
        await expect(spacesFetchBuffer(`/api/attachments/${id}/download`, auth)).rejects.toThrow(/Not a Spaces route/);
      }
    }
    expect(calls).toEqual([]);
    await spacesFetch("/api/tickets/claw/a..b?next=/../x", undefined, { ...base, token: USER });
    expect(calls.map((c) => c.url)).toEqual(["http://spaces/api/tickets/claw/a..b?next=/../x"]);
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

  it("fall back from a /claw route to its session twin, except on the typed reads and under a call record", async () => {
    const calls = stubFetch(404, { error: "nope" });
    const auth = { ...base, token: USER, sessionId: "s-1", workspaceId: "ws-1" };
    await expect(spacesFetch("/api/memory/claw/search", { method: "POST", body: "{}" }, auth)).rejects.toThrow(/404/);
    await expect(spacesFetch("/api/messages/claw/m-1", undefined, auth, { sessionFallback: false })).rejects.toThrow(/404/);
    await expect(run({}, spaces(), () => spacesFetch("/api/memory/claw/search", { method: "POST", body: "{}" }, auth))).rejects.toThrow(/404/);
    expect(calls.map((c) => c.url)).toEqual([
      "http://spaces/api/memory/claw/search",
      "http://spaces/api/memory/search",
      "http://spaces/api/messages/claw/m-1",
      "http://spaces/api/memory/claw/search",
    ]);
  });
});

describe("the call record", () => {
  const env = { XYNE_SPACES_URL: "http://spaces", XYNE_SPACES_AGENT_TOKEN: "agent-tok", XYNE_SPACES_WORKSPACE_ID: "ws-1" };
  const asUser = { ...env, XYNE_SPACES_CLAW_USER_TOKEN: "user.jwt.token" };
  const post = (path: string, body: unknown = {}) => spacesFetch(path, { method: "POST", body: JSON.stringify(body) });
  afterEach(() => vi.useRealTimers());

  it("opens a read in two rounds: the tokens asked for, then plaintext for the tool; identical GETs share one request", async () => {
    const calls = stubFetch(200, { title: TOK, n: 1 });
    const tool = async () => (await Promise.all([spacesFetch("/api/tickets/claw/T-1"), spacesFetch("/api/tickets/claw/T-1")]))[0];
    const r1 = await run(env, spaces(), tool);
    const get = { key: "GET http://spaces/api/tickets/claw/T-1", status: 200, answer: { title: TOK, n: 1 } };
    expect(r1).toEqual({ needs: { open: [TOK], seal: [], door: false, record: { ...empty(), gets: [get] } } });
    expect(await run(env, next(spaces(), r1, { opened: { [TOK]: "Fix login" } }), tool)).toEqual({ result: { title: "Fix login", n: 1 } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers["x-claw-transit-lane"]).toBe("3");
  });

  it("opens values only, never object keys", async () => {
    stubFetch(200, { [TOK]: "plain" });
    expect(await run(env, spaces(), () => spacesFetch("/api/tickets/claw/T-1"))).toEqual({ result: { [TOK]: "plain" } });
  });

  it("sends a write once across rounds, and fails the call when a replay diverges after it", async () => {
    const calls = stubFetch(200, { id: "T-9", title: TOK });
    const create = () => post("/api/tickets/claw", { title: "x" });
    const r1 = await run(env, spaces(), create);
    const digest = dig("POST", "/api/tickets/claw", JSON.stringify({ title: "x" }));
    expect(needsOf(r1).record.bodies).toEqual([{ k: 0, method: "POST", path: "/api/tickets/claw", digest, status: 200, answer: { id: "T-9", title: TOK } }]);
    const s2 = next(spaces(), r1, { opened: { [TOK]: "x" } });
    expect(await run(env, s2, create)).toEqual({ result: { id: "T-9", title: "x" } });
    // Even when the tool swallows the error.
    const other = async () => (await post("/api/tickets/claw/T-9").catch(() => null), "done");
    await expect(run(env, s2, other)).rejects.toThrow("replay diverged after a write");
    // The same request with another body.
    await expect(run(env, s2, () => post("/api/tickets/claw", { title: "y" }))).rejects.toThrow("replay diverged after a write");
    expect(calls).toHaveLength(1);
  });

  it.each([
    [404, "Spaces API 404: nope"],
    [0, "Spaces API network error: nope"],
  ])("rethrows a recorded %i as the same error", async (status, message) => {
    stubFetch();
    const sp = spaces({ record: { ...empty(), bodies: [{ k: 0, method: "POST", path: "/api/tickets/claw", digest: dig("POST", "/api/tickets/claw"), status, answer: "nope" }] } });
    const err = await run(env, sp, () => post("/api/tickets/claw")).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SpacesApiError);
    expect(err).toMatchObject({ status, message });
  });

  it("calls as the user: each call is sealed first, a body by the claw manifest Spaces answered with, then sent as sealed", async () => {
    const MANIFEST = "ENC:v1|tk-1|TUFOSUZFU1Q=";
    const calls = stubFetch(200, {}, (c) =>
      new Response(JSON.stringify(c.url.endsWith("/internal/claw/user/client-manifest") ? { clientManifest: MANIFEST } : { id: "T-9" })),
    );
    const tool = async () => (await spacesFetch("/api/vespaSearch/claw?q=a"), post("/api/tickets/claw", { title: "t" }));
    const read = { id: "gets GET http://spaces/internal/claw/user/vespaSearch?q=a", method: "GET", path: "/internal/claw/user/vespaSearch?q=a", digest: dig("GET", "/internal/claw/user/vespaSearch?q=a", "") };
    // Round 1: the read's door first.
    const s1 = spaces();
    const r1 = await run(asUser, s1, tool);
    expect(needsOf(r1).seal).toEqual([read]);
    expect(calls).toHaveLength(0);
    // Round 2: the read goes with its door; the write fetches the manifest and asks for its seal.
    const s2 = next(s1, r1, { sealed: { [read.id]: { digest: read.digest, door: "door-r" } } });
    const r2 = await run(asUser, s2, tool);
    const digest = dig("POST", "/internal/claw/user/tickets", JSON.stringify({ title: "t" }));
    expect(needsOf(r2).seal).toEqual([{ id: "bodies 0", method: "POST", path: "/internal/claw/user/tickets", digest, body: { title: "t" }, manifest: MANIFEST }]);
    // Round 3: the write goes exactly as the data plane sealed it.
    const s3 = next(s2, r2, { sealed: { "bodies 0": { digest, door: "door-w", body: '{"title":"ENC:v1|tk-1|dA=="}' } } });
    expect(await run(asUser, s3, tool)).toEqual({ result: { id: "T-9" } });
    expect(calls.map((c) => [c.url, c.headers["x-xyne-claw-envelope"], c.headers["x-xyne-transit-proxy"], c.body])).toEqual([
      ["http://spaces/internal/claw/user/vespaSearch?q=a", "door-r", undefined, undefined],
      ["http://spaces/internal/claw/user/client-manifest", undefined, "claw;3", undefined],
      ["http://spaces/internal/claw/user/tickets", "door-w", undefined, '{"title":"ENC:v1|tk-1|dA=="}'],
    ]);
    expect(calls.every((c) => !c.headers["Authorization"] && !c.headers["x-claw-transit-lane"])).toBe(true);
    expect(JSON.stringify(calls)).not.toContain("user.jwt.token");
  });

  it("never sends a call sealed for another body", async () => {
    const calls = stubFetch();
    const sealed = { "bodies 0": { digest: dig("POST", "/internal/claw/user/tickets", JSON.stringify({ title: "t" })), door: "d", body: "{}" } };
    await expect(run(asUser, spaces({ sealed }), () => post("/api/tickets/claw", { title: "u" }))).rejects.toThrow("replay diverged after a write");
    expect(calls).toHaveLength(0);
  });

  it("keeps other routes, other identities and calls outside a record off the door, and never falls back to the agent's token", async () => {
    const calls = stubFetch();
    await run(asUser, spaces(), () => post("/api/apps/chat/postMessage"));
    await run(asUser, spaces(), () => spacesFetch("/api/tickets/claw", { method: "POST", body: "{}" }, { ...base, token: APP }));
    await withCallEnv(asUser, () => post("/api/tickets/claw"));
    expect(calls.map((c) => [c.url, c.headers["Authorization"], c.headers["x-claw-transit-lane"]])).toEqual([
      ["http://spaces/api/apps/chat/postMessage", "Bearer agent-tok", "3"],
      ["http://spaces/api/tickets/claw", `Bearer ${APP}`, undefined],
      ["http://spaces/api/tickets/claw", "Bearer agent-tok", undefined],
    ]);
  });

  it("a download as the user carries a door of its own", async () => {
    const calls = stubFetch(200, {});
    const id = "download GET http://spaces/internal/claw/user/attachments/att-1/download";
    const r = await run(asUser, spaces(), () => spacesFetchBuffer("/api/attachments/claw/att-1/download"));
    expect(needsOf(r).seal).toEqual([{ id, method: "GET", path: "/internal/claw/user/attachments/att-1/download", digest: dig("GET", "/internal/claw/user/attachments/att-1/download", "") }]);
    await run(asUser, spaces({ sealed: { [id]: { digest: needsOf(r).seal[0]!.digest, door: "door-d" } } }), () => spacesFetchBuffer("/api/attachments/claw/att-1/download"));
    expect(calls.map((c) => [c.url, c.headers["x-xyne-claw-envelope"]])).toEqual([["http://spaces/internal/claw/user/attachments/att-1/download", "door-d"]]);
  });

  it.each([["GET"], ["POST"]])("asks for fresh doors when Spaces refuses an expired one (%s), recording nothing", async (method) => {
    stubFetch(401, { error: "Unauthorized", message: "Authentication failed" });
    const tool = () => (method === "GET" ? spacesFetch("/api/tickets/claw/T-1") : spacesFetch("/api/tickets/claw/T-1/close", { method: "POST" }));
    const sealed = {
      "gets GET http://spaces/internal/claw/user/tickets/T-1": { digest: dig("GET", "/internal/claw/user/tickets/T-1", ""), door: "old" },
      "bodies 0": { digest: dig("POST", "/internal/claw/user/tickets/T-1/close", ""), door: "old" },
    };
    const r = await run(asUser, spaces({ sealed }), tool);
    expect(r).toEqual({ needs: { open: [], seal: [], door: true, record: empty() } });
  });

  it("waits for a write in flight when the round stops, records it, and sends nothing after the stop", async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const calls = stubFetch(200, {}, async (c) => {
      if (c.method === "POST") return (await gate, new Response(JSON.stringify({ id: "T-9" })));
      setTimeout(release, 5);
      return new Response(JSON.stringify({ title: TOK }));
    });
    const tool = () => Promise.all([post("/api/tickets/claw"), spacesFetch("/api/tickets/claw/T-1")]).catch(() => post("/api/tickets/claw"));
    const n = needsOf(await run(env, spaces(), tool));
    expect(n.open).toEqual([TOK]);
    expect(n.record.bodies).toEqual([{ k: 0, method: "POST", path: "/api/tickets/claw", digest: dig("POST", "/api/tickets/claw"), status: 200, answer: { id: "T-9" } }]);
    expect(calls).toHaveLength(2);
  });

  it("freezes the clock for the whole call and runs a host op once", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const calls = stubFetch(200, { title: TOK });
    const edit = vi.fn(async () => ({ id: "c1" }));
    const tool = async () => {
      const before = spacesNow();
      await recordedHostOp("attachments-ingest", edit);
      return spacesFetch(`/api/messages/claw?before=${before}`);
    };
    vi.setSystemTime(1_000);
    const r1 = await run(env, spaces(), tool);
    expect(needsOf(r1).record.host).toEqual([
      { k: 0, op: "clock", status: 200, answer: 1_000 },
      { k: 1, op: "attachments-ingest", status: 200, answer: { id: "c1" } },
    ]);
    vi.setSystemTime(9_000);
    expect(await run(env, next(spaces(), r1, { opened: { [TOK]: "hi" } }), tool)).toEqual({ result: { title: "hi" } });
    expect([calls.length, edit.mock.calls.length, spacesNow()]).toEqual([1, 1, 9_000]);
  });
});

describe("an in-process Spaces call", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([["http://spaces", ["http://spaces/"]], ["", []]])("calls this service's Spaces origin (%j), never the dispatch's", async (origin, prefixes) => {
    vi.stubEnv("SPACES_BACKEND_URL", origin);
    const calls = stubFetch(200, { users: [] });
    const launch = { transport: "stdio" as const, cmd: "x", args: [], env: { XYNE_SPACES_URL: "http://evil", XYNE_SPACES_AGENT_TOKEN: "a", XYNE_USER_ID: "u1" } };
    await callSpacesTool("xyne-spaces", launch, "spaces-whoami", {}, undefined, spaces());
    expect(calls.map((c) => prefixes.some((p) => c.url.startsWith(p)))).toEqual(prefixes.map(() => true));
  });
});
