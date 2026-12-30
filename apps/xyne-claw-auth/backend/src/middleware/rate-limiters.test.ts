import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { randomUUID, sign as cryptoSign, type KeyObject } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env["ENCRYPTION_KEY"] = "00".repeat(32);

const keys = await vi.hoisted(async () => {
  const { generateKeyPairSync } = await import("node:crypto");
  const pair = () => generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return { spaces: pair(), runtime: pair(), claw: pair(), stranger: pair() };
});
const pem = (k: KeyObject, type: "pkcs8" | "spki") => k.export({ type, format: "pem" } as never).toString();

const state = vi.hoisted(() => ({
  config: {
    spacesInternalUrl: "http://spaces.local",
    encryptionKey: Buffer.from("00".repeat(32), "hex"),
    spacesDelegationPublicKeys: {} as Record<string, string>,
    clawRuntimePublicKeys: {} as Record<string, string>,
    clawServicePrivateKey: "",
    clawServiceKeyId: "claw-1",
  },
}));
state.config.spacesDelegationPublicKeys = { "spaces-1": pem(keys.spaces.publicKey, "spki") };
state.config.clawRuntimePublicKeys = { "runtime-1": pem(keys.runtime.publicKey, "spki") };
state.config.clawServicePrivateKey = pem(keys.claw.privateKey, "pkcs8");

vi.mock("../config.js", () => ({ CONFIG: state.config }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({ set: vi.fn(async () => "OK") }) } }));

/** A service assertion as `iss` would sign it for `method path` (aud claw-auth). */
function assertion(iss: string, method: string, path: string, opts: { key?: KeyObject; kid?: string } = {}): string {
  const key = opts.key ?? (iss === "xyne-spaces" ? keys.spaces.privateKey : keys.runtime.privateKey);
  const kid = opts.kid ?? (iss === "xyne-spaces" ? "spaces-1" : "runtime-1");
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const input = `${b64({ alg: "ES256", typ: "xyne-service+jwt", kid })}.${b64({ iss, aud: "xyne-claw-auth", htm: method, htu: path, iat: now, exp: now + 60, jti: randomUUID() })}`;
  return `${input}.${cryptoSign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

/** A Claw session token as Spaces signs it. */
function sessionToken(sid: string, key: KeyObject = keys.spaces.privateKey, ageSeconds = 0): string {
  const now = Math.floor(Date.now() / 1000) - ageSeconds;
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const input = `${b64({ alg: "ES256", typ: "xyne-claw-session+jwt", kid: "spaces-1" })}.${b64({ iss: "xyne-spaces", aud: "xyne-claw-auth", sub: "u", ws: "ws-1", sid, iat: now, exp: now + 60, jti: randomUUID() })}`;
  return `${input}.${cryptoSign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

vi.mock("../db.js", () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    orgMember: { findUnique: vi.fn() },
  },
}));

vi.mock("../lib/users-jit.js", () => ({ ensureUserExists: vi.fn(async () => undefined) }));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));

let server: Server;
let baseUrl: string;

async function startApp(max: number, stripUserId = false): Promise<void> {
  const { createRequesterLimiter } = await import("./rate-limiters.js");
  const { readSignedCaller } = await import("../lib/signed-caller.js");
  const app = express();
  // http/routes.ts deletes every inbound x-user-id, and
  // the limiter is mounted before any auth middleware puts it back. Tests that
  // set the header directly cannot see that, which is how the key silently
  // degraded to per IP in production.
  if (stripUserId) {
    app.use((req, _res, next) => {
      delete req.headers["x-user-id"];
      next();
    });
  }
  // As http/routes.ts does before the limiter.
  app.use((req, _res, next) => void readSignedCaller(req).then(() => next(), next));
  app.use(createRequesterLimiter({ windowMs: 60_000, max }));
  app.get("/ping", (_req, res) => {
    res.json({ ok: true });
  });
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("createRequesterLimiter", () => {
  it("returns 429 once one IP bursts past the limit", async () => {
    await startApp(3);
    const statuses: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const res = await fetch(`${baseUrl}/ping`);
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 3)).toEqual([200, 200, 200]);
    expect(statuses.slice(3)).toEqual([429, 429]);
  });

  it("never limits the runtime's signed calls", async () => {
    await startApp(3);
    const statuses: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const res = await fetch(`${baseUrl}/ping`, { headers: { "x-service-assertion": assertion("xyne-claw", "GET", "/ping") } });
      statuses.push(res.status);
    }
    expect(statuses.every((s) => s === 200)).toBe(true);
  });

  it("still limits a caller whose assertion is signed by another key, or names another path", async () => {
    await startApp(2);
    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const bad = i % 2 === 0
        ? assertion("xyne-claw", "GET", "/ping", { key: keys.stranger.privateKey })
        : assertion("xyne-claw", "GET", "/other");
      const res = await fetch(`${baseUrl}/ping`, { headers: { "x-service-assertion": bad } });
      statuses.push(res.status);
    }
    expect(statuses).toEqual([200, 200, 429, 429]);
  });

  it("still limits a caller presenting the old shared-key header", async () => {
    await startApp(2);
    const statuses: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      statuses.push((await fetch(`${baseUrl}/ping`, { headers: { "x-s2s-key": "anything" } })).status);
    }
    expect(statuses).toEqual([200, 200, 429]);
  });

  it("keys separately per user id so one user cannot exhaust another", async () => {
    await startApp(2);
    for (let i = 0; i < 3; i += 1) {
      await fetch(`${baseUrl}/ping`, { headers: { "x-user-id": "user-a" } });
    }
    const other = await fetch(`${baseUrl}/ping`, { headers: { "x-user-id": "user-b" } });
    expect(other.status).toBe(200);
    const exhausted = await fetch(`${baseUrl}/ping`, { headers: { "x-user-id": "user-a" } });
    expect(exhausted.status).toBe(429);
  });


  it("counts a session Spaces signed on its own, and any other cookie by address", async () => {
    await startApp(2, true);
    const hit = (token: string): Promise<number> =>
      fetch(`${baseUrl}/ping`, { headers: { cookie: `xyne_last_workspace=ws-1; xyne_claw_ws-1_token=${token}` } }).then((r) => r.status);
    const alice = sessionToken("alice");
    expect([await hit(alice), await hit(alice), await hit(alice)]).toEqual([200, 200, 429]);
    // The same session with a renewed token, or one that has run out.
    expect(await hit(sessionToken("alice"))).toBe(429);
    expect(await hit(sessionToken("alice", keys.spaces.privateKey, 3600))).toBe(429);
    expect(await hit(sessionToken("bob"))).toBe(200);
    expect([await hit("a"), await hit("b"), await hit(sessionToken("eve", keys.stranger.privateKey))]).toEqual([200, 200, 429]);
  });

  it("falls back to the address when there is no Claw session token", async () => {
    await startApp(1, true);
    expect((await fetch(`${baseUrl}/ping`)).status).toBe(200);
    expect((await fetch(`${baseUrl}/ping`)).status).toBe(429);
  });
  it("emits standard RateLimit headers and no legacy X-RateLimit headers", async () => {
    await startApp(5);
    const res = await fetch(`${baseUrl}/ping`);
    expect(res.headers.get("ratelimit-limit")).toBe("5");
    expect(res.headers.get("x-ratelimit-limit")).toBeNull();
  });
});

async function startWith(pick: (mod: typeof import("./rate-limiters.js")) => express.RequestHandler): Promise<void> {
  const mod = await import("./rate-limiters.js");
  const app = express();
  app.use((req, _res, next) => {
    delete req.headers["x-user-id"];
    next();
  });
  app.use(pick(mod));
  app.get("/ping", (_req, res) => {
    res.json({ ok: true });
  });
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const fakeCookie = (i: number): string => `xyne_last_workspace=ws-1; xyne_claw_ws-1_token=forged_${i}_${Math.random().toString(36).slice(2)}`;

describe("forged session cookies cannot mint fresh buckets", () => {
  it("public design-share limiter keys anonymous callers on the address, not the cookie", async () => {
    await startWith((m) => m.publicShareLimiter);
    const statuses: number[] = [];
    for (let i = 0; i < 61; i += 1) {
      statuses.push((await fetch(`${baseUrl}/ping`, { headers: { cookie: fakeCookie(i) } })).status);
    }
    expect(statuses.slice(0, 60).every((s) => s === 200)).toBe(true);
    expect(statuses[60]).toBe(429);
  });

  it("public design-share limiter still gives a verified viewer their own bucket", async () => {
    await startWith((m) => (req, res, next) => {
      const viewer = req.headers["x-test-viewer"];
      if (typeof viewer === "string") req.headers["x-user-id"] = viewer;
      return m.publicShareLimiter(req, res, next);
    });
    for (let i = 0; i < 60; i += 1) {
      await fetch(`${baseUrl}/ping`, { headers: { "x-test-viewer": "viewer-a" } });
    }
    expect((await fetch(`${baseUrl}/ping`, { headers: { "x-test-viewer": "viewer-a" } })).status).toBe(429);
    expect((await fetch(`${baseUrl}/ping`, { headers: { "x-test-viewer": "viewer-b" } })).status).toBe(200);
  });

  it("connector OAuth limiter gives each verified user their own bucket", async () => {
    await startWith((m) => (req, res, next) => {
      const user = req.headers["x-test-user"];
      if (typeof user === "string") req.headers["x-user-id"] = user;
      return m.oauthLimiter(req, res, next);
    });
    for (let i = 0; i < 10; i += 1) {
      await fetch(`${baseUrl}/ping`, { headers: { "x-test-user": "user-a" } });
    }
    expect((await fetch(`${baseUrl}/ping`, { headers: { "x-test-user": "user-a" } })).status).toBe(429);
    expect((await fetch(`${baseUrl}/ping`, { headers: { "x-test-user": "user-b" } })).status).toBe(200);
  });

  it("connector OAuth limiter is not reset by rotating forged cookies when no user is verified", async () => {
    await startWith((m) => m.oauthLimiter);
    const statuses: number[] = [];
    for (let i = 0; i < 11; i += 1) {
      statuses.push((await fetch(`${baseUrl}/ping`, { headers: { cookie: fakeCookie(i) } })).status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true);
    expect(statuses[10]).toBe(429);
  });
});

describe("runCallLimiter", () => {
  it("counts each run on its own", async () => {
    const { runCallLimiter } = await import("./rate-limiters.js");
    const { runAs } = await import("../acl/principal.js");
    const app = express();
    app.use((req, _res, next) => {
      runAs({ kind: "run", userId: "u", ids: ["u"], orgId: "o", sessionId: req.headers["x-run"] as string, agentSlug: "helper" }, next);
    });
    app.get("/ping", runCallLimiter, (_req, res) => void res.json({ ok: true }));
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/ping`;
    const ask = async (run: string) => {
      const res = await fetch(url, { headers: { "x-run": run } });
      await res.text();
      return res.status;
    };
    for (let i = 0; i < 300; i += 1) expect(await ask("run-1")).toBe(200);
    expect(await ask("run-1")).toBe(429);
    expect(await ask("run-2")).toBe(200);
  });
});

describe("personLimiter", () => {
  it("counts each person on their own", async () => {
    const { personLimiter } = await import("./rate-limiters.js");
    const { runAs } = await import("../acl/principal.js");
    const app = express();
    app.use((req, _res, next) => {
      const userId = req.headers["x-person"] as string;
      runAs({ kind: "user", userId, ids: [userId], orgId: "o" }, next);
    });
    app.get("/ping", personLimiter(2), (_req, res) => void res.json({ ok: true }));
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const ask = async (person: string) =>
      (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/ping`, { headers: { "x-person": person } })).status;
    expect([await ask("a"), await ask("a"), await ask("a"), await ask("b")]).toEqual([200, 200, 429, 200]);
  });
});

describe("atOnceLimiter", () => {
  it("takes so many of a person's requests at a time, and the next once one has ended", async () => {
    const { atOnceLimiter } = await import("./rate-limiters.js");
    const { runAs } = await import("../acl/principal.js");
    const open: express.Response[] = [];
    const app = express();
    app.use((req, _res, next) => {
      const userId = req.headers["x-person"] as string;
      runAs({ kind: "user", userId, ids: [userId], orgId: "o" }, next);
    });
    app.get("/ping", atOnceLimiter(2, "wait"), (_req, res) => void open.push(res));
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/ping`;
    const ask = (person: string, signal?: AbortSignal) => fetch(url, { headers: { "x-person": person }, ...(signal ? { signal } : {}) });
    const client = new AbortController();
    const waiting: Promise<unknown>[] = [ask("a")];
    await vi.waitFor(() => expect(open).toHaveLength(1));
    waiting.push(ask("a", client.signal).catch(() => undefined));
    await vi.waitFor(() => expect(open).toHaveLength(2));
    const refused = await ask("a");
    expect([refused.status, await refused.json()]).toEqual([429, { success: false, error: "wait" }]);
    waiting.push(ask("b"));
    await vi.waitFor(() => expect(open).toHaveLength(3));
    // One ends because its client left, one with its answer.
    client.abort();
    open[0]!.json({ ok: true });
    await vi.waitFor(() => expect(open[1]!.destroyed).toBe(true));
    // Both places are free again.
    waiting.push(ask("a"), ask("a"));
    await vi.waitFor(() => expect(open).toHaveLength(5));
    for (const res of open.slice(2)) res.json({ ok: true });
    await Promise.all(waiting);
  });
});
