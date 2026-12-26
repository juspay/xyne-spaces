/**
 * The order a request goes through (headers, limit, body) and the limits per person, run and
 * session, on the real app (http/routes.ts mountRoutes). Stubbed: who is signed in, the database
 * (in memory), Redis, and the calls out.
 */
import { generateKeyPairSync, randomUUID, sign, type KeyObject } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { NextFunction, Request, Response } from "express";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryDb } from "../acl/memory-db.testkit.js";

// Some tests make hundreds of calls.
vi.setConfig({ testTimeout: 60_000 });

const m = vi.hoisted(() => ({
  db: undefined as unknown,
  internalFetch: vi.fn(async (_url: string, _init: { body: string }) => Response.json({ success: true, data: {} })),
  signingIn: undefined as (() => Promise<void>) | undefined,
  speech: vi.fn(async () => ({ audioBase64: "", mimeType: "audio/mpeg" })),
}));
await vi.hoisted(async () => {
  const { randomBytes } = await import("node:crypto");
  process.env["ENCRYPTION_KEY"] ||= randomBytes(32).toString("hex");
});

const ACTIVE = { status: "ACTIVE" };
m.db = memoryDb({
  User: ["user-a", "user-b", "user-c"].map((id) => ({ id, orgId: "org-1", org: ACTIVE })),
  Organization: [{ id: "org-1", ...ACTIVE }],
  OrgMember: [],
  Agent: [],
  AgentRun: [],
}).client;

vi.mock("../db.js", () => ({ get prisma() { return m.db; } }));
vi.mock("../lib/users-jit.js", async (original) => ({ ...(await original<object>()), userIdAliasesFor: async (id: string) => [id] }));
// The signed-in person is the one x-test-user names.
vi.mock("../middleware/require-auth.js", async (original) => {
  const { enterAs } = await import("../acl/principal.js");
  const signIn = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    await m.signingIn?.();
    const userId = req.headers["x-test-user"];
    if (typeof userId !== "string") {
      res.status(401).json({ success: false });
      return;
    }
    Object.assign(req.headers, { "x-user-id": userId, "x-org-id": "org-1" });
    enterAs(req, { kind: "user", userId, ids: [userId], orgId: "org-1" }, next);
  };
  return { ...(await original<object>()), requireAuth: signIn, requireUserAuth: signIn };
});
vi.mock("../lib/safe-fetch.js", async (original) => ({ ...(await original<object>()), internalFetch: m.internalFetch }));
vi.mock("../routes/tools.js", async (original) => ({ ...(await original<object>()), buildAvailableToolsCatalog: async () => ({ subagents: [], integrations: [] }) }));
vi.mock("../lib/azure-tts.js", async (original) => ({ ...(await original<object>()), synthesizeSpeech: m.speech }));
vi.mock("../lib/page-panel-calls.js", async (original) => ({ ...(await original<object>()), servePagePanelStream: async (deps: { write: (chunk: string) => void }) => (deps.write(":ok\n\n"), () => {}) }));

const { CONFIG } = await import("../config.js");
const { redisService } = await import("../redis.js");
const { mintSessionToken } = await import("../lib/session-tokens.js");
const { loggerContext } = await import("../logger.js");
const { mountRoutes } = await import("./routes.js");

const keys = {} as Record<string, KeyObject>;
for (const [iss, field] of [["xyne-spaces", "spacesDelegationPublicKeys"], ["xyne-claw", "clawRuntimePublicKeys"], ["xyne-claw-data-plane", "clawDataPlanePublicKeys"]] as const) {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  keys[iss] = pair.privateKey;
  Object.assign(CONFIG, { [field]: { k1: pair.publicKey.export({ type: "spki", format: "pem" }).toString() } });
}
// claw-auth's own key, for its calls to the runtime.
const own = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey;
Object.assign(CONFIG, { clawServicePrivateKey: own.export({ type: "pkcs8", format: "pem" }).toString(), clawServiceKeyId: "claw-1" });

const BASE = "/claw/api/v1";
let origin = "";
let address = "";
let addresses = 0;
const app = express();
app.set("trust proxy", 1);
mountRoutes(app);
app.post(`${BASE}/probe`, (req, res) => {
  const raw = (req as unknown as { rawBody?: Buffer }).rawBody;
  res.json({ body: req.body as unknown, raw: raw?.toString(), userId: req.headers["x-user-id"], requestId: loggerContext.getStore()?.requestId });
});
const server = createServer(app);

beforeAll(async () => {
  vi.spyOn(redisService, "getConnection").mockReturnValue({ set: async () => "OK" } as never);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
// Each test calls from an address of its own.
beforeEach(() => {
  address = `10.0.0.${++addresses}`;
  vi.clearAllMocks();
});

const call = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown, signal?: AbortSignal) =>
  fetch(`${origin}${BASE}${path}`, {
    method,
    headers: { "x-forwarded-for": address, "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    ...(signal ? { signal } : {}),
  });

/** The header `iss` proves itself with on `method path`. */
function service(iss: string, method: string, path: string): Record<string, string> {
  return { "x-service-assertion": token(iss, "xyne-service+jwt", { htm: method, htu: `${BASE}${path}` }) };
}

/** A token `iss` signs for claw-auth. */
function token(iss: string, typ: string, more: object): string {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const claims = { iss, aud: "xyne-claw-auth", iat: now, exp: now + 60, jti: randomUUID(), ...more };
  const input = `${b64({ alg: "ES256", typ, kid: "k1" })}.${b64(claims)}`;
  return `${input}.${sign("sha256", Buffer.from(input), { key: keys[iss]!, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

const runToken = (sessionId: string, userId = "user-a") => mintSessionToken({ sessionId, userId, orgId: "org-1", agentSlug: "helper", ttlSeconds: 3600 });

/** The statuses of `n` calls, one after another. */
async function statuses(n: number, one: (i: number) => Promise<globalThis.Response>): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < n; i += 1) {
    const res = await one(i);
    await res.arrayBuffer();
    out.push(res.status);
  }
  return out;
}
const count = (all: number[], status: number) => all.filter((s) => s === status).length;

describe("a request's body", () => {
  it("reaches the route parsed and as sent, with the request's log context and no caller-named user", async () => {
    const res = await call("POST", "/probe", { "x-user-id": "user-b", "x-request-id": "req-7" }, '{ "a": 1 }');
    expect(await res.json()).toEqual({ body: { a: 1 }, raw: '{ "a": 1 }', requestId: "req-7" });
  });

  it("answers 400 when it can't be parsed and 413 when it is too large", async () => {
    const malformed = await call("POST", "/probe", {}, "{ not json");
    expect([malformed.status, await malformed.json()]).toEqual([400, { success: false, error: "Invalid request body" }]);
    const large = await call("POST", "/probe", { "content-type": "application/x-www-form-urlencoded" }, `a=${"x".repeat(1024 * 1024)}`);
    const zipped = await call("POST", "/probe", { "content-encoding": "gzip" }, "not gzip");
    expect(zipped.status).toBe(400);
    expect([large.status, await large.json()]).toEqual([413, { success: false, error: "Request body too large" }]);
  });

  it("is not read outside the API's path", async () => {
    const res = await fetch(`${origin}/claw/api/other`, { method: "POST", headers: { "content-type": "application/json" }, body: "{ not json" });
    expect(res.status).toBe(404);
  });

  it("is not read once the caller is over the API limit", async () => {
    const got = await statuses(601, () => call("POST", "/probe", {}, "{ not json"));
    expect(count(got, 400)).toBe(600);
    expect(got[600]).toBe(429);
  });

  it("counts webhook calls like any other, but for events Spaces signed", async () => {
    const send = (headers = {}) => call("POST", "/webhook/app/app-1", headers, "{ not json");
    expect(count(await statuses(601, () => send()), 429)).toBe(1);
    expect((await send({ "x-spaces-event": "not.a.token" })).status).toBe(429);
    const event = token("xyne-spaces", "claw-event+jwt", { sub: "user-a", ws: "ws-1", app: "app-1", bh: "00" });
    expect((await send({ "x-spaces-event": event })).status).toBe(400);
  });
});

describe("tool calls", () => {
  // GET is no route here: a call that passes auth and the limit answers 404.
  const toolCall = (sid: string) =>
    call("GET", `/sessions/${sid}/mcp/call`, { ...service("xyne-claw-data-plane", "GET", `/sessions/${sid}/mcp/call`), authorization: `Bearer ${runToken(sid)}` });

  it("are counted per session, 600 a minute, whatever address they share", async () => {
    const both = await statuses(700, (i) => toolCall(i % 2 ? "run-1" : "run-2"));
    expect(count(both, 404)).toBe(700);
    const one = await statuses(251, () => toolCall("run-1"));
    expect(count(one, 404)).toBe(250);
    expect(one[250]).toBe(429);
    expect((await toolCall("run-2")).status).toBe(404);
    const signing = "/sessions/run-1/actions/sign";
    expect((await call("POST", signing, { ...service("xyne-claw", "POST", signing), authorization: `Bearer ${runToken("run-1")}` }, {})).status).toBe(429);
  });
});

describe("limits per person", () => {
  const as = (user: string) => ({ "x-test-user": user });

  it("takes 30 skill previews and 10 imports a minute", async () => {
    for (const [path, max] of [["/skills/import/preview", 30], ["/skills/import", 10]] as const) {
      expect(await statuses(max + 1, () => call("POST", path, as("user-a"), {})), path).toEqual([...Array<number>(max).fill(400), 429]);
    }
    expect((await call("POST", "/skills/import/preview", as("user-b"), {})).status).toBe(400);
  });

  it("takes 20 prompt-writing calls a minute together", async () => {
    const routes = [["/agents/generate-prompt", { intent: "x" }], ["/agents/generate-output-format", { description: "x" }], ["/agents/suggest-tools", { description: "x" }]] as const;
    const got = await statuses(21, (i) => call("POST", routes[i % 3]![0], as("user-a"), routes[i % 3]![1]));
    expect(got).toEqual([...Array<number>(20).fill(200), 429]);
    expect(m.internalFetch).toHaveBeenCalledTimes(20);
  });

  it("refuses a prompt text over 20,000 characters, and cuts the one sent to suggest tools", async () => {
    const long = "x".repeat(20_001);
    expect((await call("POST", "/agents/generate-prompt", as("user-b"), { intent: long })).status).toBe(400);
    expect((await call("POST", "/agents/generate-output-format", as("user-b"), { description: long })).status).toBe(400);
    expect(m.internalFetch).not.toHaveBeenCalled();
    expect((await call("POST", "/agents/generate-prompt", as("user-b"), { intent: long.slice(1) })).status).toBe(200);
    expect((await call("POST", "/agents/suggest-tools", as("user-b"), { systemPrompt: long })).status).toBe(200);
    expect((JSON.parse(m.internalFetch.mock.calls[1]![1].body) as { intent: string }).intent).toHaveLength(20_000);
  });

  it("takes 30 run starts a minute over both chat routes", async () => {
    // A conversation id that isn't a string: refused after the limit, before a run.
    const start = (user: string, i: number) => call("POST", i % 2 ? "/run/stream" : "/agent-chat/helper/chat", as(user), { userId: user, conversationId: 1 });
    expect(await statuses(31, (i) => start("user-a", i))).toEqual([...Array<number>(30).fill(400), 429]);
    expect((await start("user-b", 0)).status).toBe(400);
    expect((await start("user-b", 1)).status).toBe(400);
  });

  it("keeps at most 10 page streams open", async () => {
    const streams: globalThis.Response[] = []; // Kept: a dropped response closes its stream.
    const open = async (user: string, signal?: AbortSignal) => {
      const res = await call("GET", "/surface/page-calls/stream?runIds=run-1", as(user), undefined, signal);
      streams.push(res);
      return res;
    };
    const first = new AbortController();
    expect((await open("user-a", first.signal)).status).toBe(200);
    for (let i = 0; i < 9; i += 1) expect((await open("user-a")).status).toBe(200);
    expect((await open("user-a")).status).toBe(429);
    expect((await open("user-b")).status).toBe(200);
    first.abort();
    await vi.waitFor(async () => expect((await open("user-a")).status).toBe(200));
    expect((await open("user-a")).status).toBe(429);
  });

  it("doesn't count a page stream whose client left during sign-in", async () => {
    const open = (signal?: AbortSignal) => call("GET", "/surface/page-calls/stream?runIds=run-1", as("user-c"), undefined, signal);
    for (let i = 0; i < 10; i += 1) {
      const client = new AbortController();
      let left = false;
      m.signingIn = async () => {
        client.abort();
        await new Promise((resolve) => setTimeout(resolve, 50));
        left = true;
      };
      await expect(open(client.signal)).rejects.toThrow();
      await vi.waitFor(() => expect(left).toBe(true));
    }
    m.signingIn = undefined;
    const streams: globalThis.Response[] = [];
    for (let i = 0; i < 10; i += 1) streams.push(await open());
    expect(streams.map((res) => res.status)).toEqual(Array<number>(10).fill(200));
  });
});

describe("narration", () => {
  const narrate = (iss: string, headers: Record<string, string> = {}) =>
    call("POST", "/internal/tts", { ...service(iss, "POST", "/internal/tts"), ...headers }, { text: "hello" });

  it("from the runtime needs the run's token, 60 a minute for the run's person", async () => {
    expect((await narrate("xyne-claw")).status).toBe(401);
    expect(m.speech).not.toHaveBeenCalled();
    const got = await statuses(61, (i) => narrate("xyne-claw", { "x-session-token": runToken(`run-${i}`) }));
    expect(got).toEqual([...Array<number>(60).fill(200), 429]);
    expect((await narrate("xyne-claw", { "x-session-token": runToken("run-b", "user-b") })).status).toBe(200);
  });

  it("from Spaces needs only its assertion, and isn't counted", async () => {
    expect(count(await statuses(70, () => narrate("xyne-spaces")), 200)).toBe(70);
  });
});
