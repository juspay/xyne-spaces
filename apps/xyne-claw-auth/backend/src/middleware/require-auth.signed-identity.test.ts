import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";
import { exportSPKI, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { createHash, generateKeyPairSync, randomUUID, sign as signRaw } from "node:crypto";

const runtimeKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
/** A runtime service assertion for GET /claw/api/v1/test (what call() sends). */
function runtimeAssertion(key = runtimeKeys.privateKey): string {
  const now = Math.floor(Date.now() / 1000);
  const input = `${b64({ alg: "ES256", typ: "xyne-service+jwt", kid: "runtime-1" })}.${b64({ iss: "xyne-claw", aud: "xyne-claw-auth", iat: now, exp: now + 60, jti: randomUUID(), htm: "GET", htu: "/claw/api/v1/test" })}`;
  return `${input}.${signRaw("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

process.env["ENCRYPTION_KEY"] = "00".repeat(32);

const state = vi.hoisted(() => ({
  clawUserId: undefined as string | undefined,
  config: {
    clawServicePrivateKey: "",
    clawServiceKeyId: "claw-1",
    clawRuntimePublicKeys: {} as Record<string, string>,
    spacesInternalUrl: "http://spaces.local",
    encryptionKey: Buffer.from("00".repeat(32), "hex"),
    sessionSigningKey: Buffer.from("11".repeat(32), "hex"),
    spacesDelegationPublicKeys: {} as Record<string, string>,
  },
}));

vi.mock("../config.js", () => ({ CONFIG: state.config }));
const seenJti = vi.hoisted(() => new Set<string>());
const redisDown = vi.hoisted(() => ({ value: false }));
vi.mock("../redis.js", () => ({
  redisService: { getConnection: () => ({ set: async (k: string) => redisDown.value ? Promise.reject(new Error("down")) : (seenJti.has(k) ? null : (seenJti.add(k), "OK")), get: async () => "another call's value" }) },
}));
vi.mock("../lib/users-jit.js", () => ({
  ensureUserExists: vi.fn(async () => undefined),
  resolveClawUserIdForSpacesIdentity: vi.fn(async () => state.clawUserId),
  userIdAliasesFor: vi.fn(async (id: string) => [id]),
}));
vi.mock("../db.js", () => ({
  prisma: { user: { findUnique: vi.fn() }, orgMember: { findUnique: vi.fn() }, agent: { findUnique: vi.fn() }, agentRun: { findUnique: vi.fn(async () => null) } },
}));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));

let privateKey: CryptoKey;
let otherPrivateKey: CryptoKey;

beforeAll(async () => {
  const pair = await generateKeyPair("ES256", { extractable: true });
  privateKey = pair.privateKey;
  state.config.spacesDelegationPublicKeys = { "spaces-1": await exportSPKI(pair.publicKey) };
  state.config.clawRuntimePublicKeys = { "runtime-1": runtimeKeys.publicKey.export({ type: "spki", format: "pem" }).toString() };
  otherPrivateKey = (await generateKeyPair("ES256")).privateKey;
});

async function delegation(opts: {
  /** The header's typ (default: Spaces' per-request kind). */
  typ?: string;
  sub?: string;
  ws?: string;
  kid?: string;
  key?: CryptoKey;
  aud?: string;
  iss?: string;
  lifetimeSeconds?: number;
  expiredSecondsAgo?: number;
  /** The request it is bound to (default: what call() sends); null for an unbound token. */
  bind?: { htm: string; htu: string; body?: string } | null;
  jti?: string;
} = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const iat = opts.expiredSecondsAgo ? now - opts.expiredSecondsAgo - (opts.lifetimeSeconds ?? 300) : now;
  const bind = opts.bind === undefined ? { htm: "GET", htu: "/claw/api/v1/test" } : opts.bind;
  const binding = bind ? { htm: bind.htm, htu: bind.htu, bh: createHash("sha256").update(bind.body ?? "").digest("hex") } : {};
  const jwt = new SignJWT({ ...(opts.ws ? { ws: opts.ws } : {}), prp: "test", ...binding })
    .setProtectedHeader({ alg: "ES256", kid: opts.kid ?? "spaces-1", typ: opts.typ ?? "xyne-spaces-delegation+jwt" })
    .setIssuer(opts.iss ?? "xyne-spaces")
    .setAudience(opts.aud ?? "xyne-claw-auth")
    .setIssuedAt(iat)
    .setExpirationTime(iat + (opts.lifetimeSeconds ?? 300))
    .setJti(opts.jti ?? randomUUID());
  if (opts.sub !== "") jwt.setSubject(opts.sub ?? "spaces-user-1");
  return jwt.sign(opts.key ?? privateKey);
}

function call(headers: Record<string, string>, request: { method?: string; url?: string; body?: string } = {}) {
  const req = {
    method: request.method ?? "GET",
    originalUrl: request.url ?? "/claw/api/v1/test",
    headers: { ...headers },
    ...(request.body ? { rawBody: Buffer.from(request.body) } : {}),
  } as unknown as Request;
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn(), setHeader: vi.fn(), locals: {} } as unknown as Response;
  const next: NextFunction = vi.fn();
  return { req, res, next };
}

describe("requireAuth: Spaces delegation token", () => {
  beforeEach(() => {
    state.clawUserId = "claw-canonical-1";
  });

  it("takes the user from the token and ignores a caller-chosen x-user-id", async () => {
    const { requireAuth } = await import("./require-auth.js");
    const { req, res, next } = call({
      "x-spaces-delegation": await delegation({ ws: "ws-1" }),
      "x-s2s-key": "s2s-secret",
      "x-user-id": "victim",
      "x-spaces-user-id": "victim",
    });
    await requireAuth(req, res, next);
    expect(next).toHaveBeenCalledOnce();
    expect(req.headers["x-user-id"]).toBe("claw-canonical-1");
    expect(req.headers["x-spaces-user-id"]).toBe("spaces-user-1");
    expect(req.headers["x-spaces-workspace-id"]).toBe("ws-1");
    const { ensureUserExists } = await import("../lib/users-jit.js");
    expect(ensureUserExists).toHaveBeenCalledWith("spaces-user-1", "require-auth", undefined, { signedInTo: "ws-1" });
  });

  it.each([
    ["signed with an unknown key", async () => delegation({ key: otherPrivateKey })],
    ["unknown kid", async () => delegation({ kid: "nope" })],
    ["wrong audience", async () => delegation({ aud: "someone-else" })],
    ["wrong issuer", async () => delegation({ iss: "someone-else" })],
    ["expired", async () => delegation({ expiredSecondsAgo: 120 })],
    ["lifetime over 10 minutes", async () => delegation({ lifetimeSeconds: 3600 })],
    ["no subject", async () => delegation({ sub: "" })],
    ["garbage", async () => "not-a-jwt"],
    ["not bound to a request", async () => delegation({ bind: null })],
    ["bound to another method", async () => delegation({ bind: { htm: "POST", htu: "/claw/api/v1/test" } })],
    ["bound to another path", async () => delegation({ bind: { htm: "GET", htu: "/claw/api/v1/other" } })],
    ["bound to another body", async () => delegation({ bind: { htm: "GET", htu: "/claw/api/v1/test", body: "{}" } })],
  ])("rejects a token %s with 401, even alongside a valid S2S key", async (_name, make) => {
    const { requireAuth } = await import("./require-auth.js");
    const { req, res, next } = call({
      "x-spaces-delegation": await make(),
      "x-s2s-key": "s2s-secret",
      "x-user-id": "victim",
    });
    await requireAuth(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
  });
});

describe("delegatedPerson", () => {
  it("names the token's person and workspace, once for a request; no token or a refused one names nobody", async () => {
    const { delegatedPerson } = await import("./require-auth.js");
    const token = await delegation({ ws: "ws-1" });
    const { req } = call({ "x-spaces-delegation": token });
    expect(await delegatedPerson(req)).toMatchObject({ spacesUserId: "spaces-user-1", workspaceId: "ws-1" });
    expect(await delegatedPerson(req)).toMatchObject({ spacesUserId: "spaces-user-1" });
    expect(await delegatedPerson(call({ "x-spaces-delegation": token }).req)).toBe("rejected");
    expect(await delegatedPerson(call({}).req)).toBe("rejected");
    expect(await delegatedPerson(call({ "x-spaces-delegation": await delegation() }, { method: "POST", body: "{}" }).req)).toBe("rejected");
    redisDown.value = true;
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const held = delegatedPerson(call({ "x-spaces-delegation": await delegation() }).req);
      await vi.runAllTimersAsync();
      expect(await held).toBe("unavailable");
    } finally {
      vi.useRealTimers();
      redisDown.value = false;
    }
  });
});

describe("requireAuth: delegation bound to one request", () => {
  beforeEach(() => {
    state.clawUserId = "claw-canonical-1";
  });

  it("checks the body hash against the exact bytes received", async () => {
    const { requireAuth } = await import("./require-auth.js");
    const body = JSON.stringify({ conversationId: "c-1" });
    const token = await delegation({ bind: { htm: "POST", htu: "/claw/api/v1/test", body } });
    const ok = call({ "x-spaces-delegation": token }, { method: "POST", body });
    await requireAuth(ok.req, ok.res, ok.next);
    expect(ok.next).toHaveBeenCalledOnce();

    const tampered = call({ "x-spaces-delegation": await delegation({ bind: { htm: "POST", htu: "/claw/api/v1/test", body } }) }, { method: "POST", body: body.replace("c-1", "c-2") });
    await requireAuth(tampered.req, tampered.res, tampered.next);
    expect(tampered.res.status).toHaveBeenCalledWith(401);
  });

  it("accepts a token once: a replay on a new request is refused", async () => {
    const { requireAuth } = await import("./require-auth.js");
    const token = await delegation();
    const first = call({ "x-spaces-delegation": token });
    await requireAuth(first.req, first.res, first.next);
    expect(first.next).toHaveBeenCalledOnce();
    const again = call({ "x-spaces-delegation": token });
    await requireAuth(again.req, again.res, again.next);
    expect(again.next).not.toHaveBeenCalled();
    expect(again.res.status).toHaveBeenCalledWith(401);
  });

  it("answers 503 when Redis can't say whether the token was used", async () => {
    const { requireAuth } = await import("./require-auth.js");
    const { req, res, next } = call({ "x-spaces-delegation": await delegation() });
    redisDown.value = true;
    try {
      await requireAuth(req, res, next);
    } finally {
      redisDown.value = false;
    }
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(503);
  });

  it("stacked auth on one request claims the token once", async () => {
    const { requireAuth } = await import("./require-auth.js");
    const { req, res, next } = call({ "x-spaces-delegation": await delegation() });
    await requireAuth(req, res, next);
    await requireAuth(req, res, next);
    expect(next).toHaveBeenCalledTimes(2);
    expect(req.headers["x-user-id"]).toBe("claw-canonical-1");
  });

  it("accepts the path when a proxy stripped a prefix Spaces called", async () => {
    const { requireAuth } = await import("./require-auth.js");
    const { req, res, next } = call({ "x-spaces-delegation": await delegation({ bind: { htm: "GET", htu: "/claw-auth/claw/api/v1/test" } }) });
    await requireAuth(req, res, next);
    expect(next).toHaveBeenCalledOnce();
  });

  it("refuses a token that names no request: there is no setting to allow it", async () => {
    const { requireAuth } = await import("./require-auth.js");
    const { req, res, next } = call({ "x-spaces-delegation": await delegation({ bind: null }) });
    await requireAuth(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
  });

  it("refuses any other kind of Spaces token, though they share Spaces' key", async () => {
    const { requireAuth } = await import("./require-auth.js");
    for (const other of [
      { typ: "JWT" },
      { typ: "xyne-spaces-session+jwt", aud: "xyne-spaces" },
      { typ: "xyne-spaces-session+jwt" },
      { typ: "claw-event+jwt" },
    ]) {
      const { req, res, next } = call({ "x-spaces-delegation": await delegation(other) });
      await requireAuth(req, res, next);
      expect(next, JSON.stringify(other)).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
    }
  });
});

describe("requireAuth: a run token names no user", () => {
  it("with the runtime's assertion, authenticates only the service: the run's user is not taken", async () => {
    const { mintSessionToken } = await import("../lib/session-tokens.js");
    const { requireAuth, verifiedUser } = await import("./require-auth.js");
    const token = mintSessionToken({ sessionId: "sess-1", userId: "claw-user-9", agentSlug: "a", ttlSeconds: 600 });
    const { req, res, next } = call({ "x-session-token": token, "x-service-assertion": runtimeAssertion(), "x-user-id": "victim" });
    await requireAuth(req, res, next);
    expect(next).toHaveBeenCalledOnce();
    expect(req.headers["x-user-id"]).toBeUndefined();
    expect(req.session).toBeUndefined();
    expect(verifiedUser(req)).toBeUndefined();
  });

  it("without an assertion: 401", async () => {
    const { mintSessionToken } = await import("../lib/session-tokens.js");
    const { requireAuth } = await import("./require-auth.js");
    const token = mintSessionToken({ sessionId: "sess-1", userId: "claw-user-9", ttlSeconds: 600 });
    const { req, res, next } = call({ "x-session-token": token });
    await requireAuth(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
  });
});

describe("requireAgentRun", () => {
  it("takes the user from the run token (with the runtime's assertion) and sets req.session", async () => {
    const { mintSessionToken } = await import("../lib/session-tokens.js");
    const { requireAgentRun, verifiedUser } = await import("./require-auth.js");
    const token = mintSessionToken({ sessionId: "sess-1", userId: "claw-user-9", agentSlug: "a", ttlSeconds: 600 });
    const { req, res, next } = call({ "x-session-token": token, "x-service-assertion": runtimeAssertion(), "x-user-id": "victim" });
    await requireAgentRun(req, res, next);
    expect(next).toHaveBeenCalledOnce();
    expect(req.headers["x-user-id"]).toBe("claw-user-9");
    expect(req.session).toMatchObject({ userId: "claw-user-9", sessionId: "sess-1", agentSlug: "a" });
    expect(verifiedUser(req)).toMatchObject({ userId: "claw-user-9", via: "run-token" });
  });

  it("rejects a run token without a runtime assertion (not a general bearer), even with an old shared key", async () => {
    const { mintSessionToken } = await import("../lib/session-tokens.js");
    const { requireAgentRun } = await import("./require-auth.js");
    const token = mintSessionToken({ sessionId: "sess-1", userId: "claw-user-9", ttlSeconds: 600 });
    for (const headers of [{ "x-session-token": token }, { "x-session-token": token, "x-s2s-key": "s2s-secret" }]) {
      const { req, res, next } = call(headers);
      await requireAgentRun(req, res, next);
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
    }
  });

  it("rejects a run token with an assertion signed by any other key", async () => {
    const { mintSessionToken } = await import("../lib/session-tokens.js");
    const { requireAgentRun } = await import("./require-auth.js");
    const token = mintSessionToken({ sessionId: "sess-1", userId: "claw-user-9", ttlSeconds: 600 });
    const stranger = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const { req, res, next } = call({ "x-session-token": token, "x-service-assertion": runtimeAssertion(stranger.privateKey) });
    await requireAgentRun(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
  });

  it("rejects a tampered run token, and a request with no run token, with 401", async () => {
    const { mintSessionToken } = await import("../lib/session-tokens.js");
    const { requireAgentRun } = await import("./require-auth.js");
    const token = mintSessionToken({ sessionId: "sess-1", userId: "claw-user-9", ttlSeconds: 600 });
    const [payload] = token.split(".");
    const forged = `${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload!, "base64url").toString()), uid: "victim" })).toString("base64url")}.${token.split(".")[1]}`;
    for (const headers of [{ "x-session-token": forged, "x-service-assertion": runtimeAssertion() }, { "x-service-assertion": runtimeAssertion() }]) {
      const { req, res, next } = call(headers);
      await requireAgentRun(req, res, next);
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
    }
  });
});

describe("requireAuth: no shared key — a service names no user", () => {
  beforeEach(() => {
    state.clawUserId = "claw-canonical-1";
  });

  it("a runtime assertion alone authenticates the service and names no user", async () => {
    const { requireAuth } = await import("./require-auth.js");
    const { req, res, next } = call({
      "x-service-assertion": runtimeAssertion(),
      "x-user-id": "victim",
      "x-spaces-user-id": "victim",
      "x-spaces-workspace-id": "ws-victim",
    });
    await requireAuth(req, res, next);
    expect(next).toHaveBeenCalledOnce();
    expect(req.headers["x-user-id"]).toBeUndefined();
    expect(req.headers["x-spaces-user-id"]).toBeUndefined();
    expect(req.headers["x-spaces-workspace-id"]).toBeUndefined();
  });

  it("the old shared key header means nothing: 401", async () => {
    const { requireAuth } = await import("./require-auth.js");
    const { req, res, next } = call({ "x-s2s-key": "s2s-secret", "x-user-id": "ws-member-1" });
    await requireAuth(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
  });

  it("a replayed assertion is refused", async () => {
    const { requireAuth } = await import("./require-auth.js");
    const a = runtimeAssertion();
    const first = call({ "x-service-assertion": a });
    await requireAuth(first.req, first.res, first.next);
    expect(first.next).toHaveBeenCalledOnce();
    const again = call({ "x-service-assertion": a });
    await requireAuth(again.req, again.res, again.next);
    expect(again.next).not.toHaveBeenCalled();
  });

  it("no assertion and no token: 401", async () => {
    const { requireAuth } = await import("./require-auth.js");
    const { req, res, next } = call({ "x-user-id": "victim" });
    await requireAuth(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
  });
});

describe("requireResultToken", () => {
  /** A result POST for `sessionId`, with `token` as its run token. */
  async function result(sessionId: string, token?: string) {
    const { requireResultToken } = await import("./require-auth.js");
    const { req, res, next } = call(token ? { "x-session-token": token } : {});
    (req as unknown as { body: unknown }).body = { sessionId };
    await requireResultToken((r) => r.body?.sessionId)(req, res, next);
    return { res, next };
  }

  it("takes the run's own token only, and hands the route its user", async () => {
    const { mintSessionToken } = await import("../lib/session-tokens.js");
    const { resultRun } = await import("./require-auth.js");
    const token = mintSessionToken({ sessionId: "sess-1", userId: "claw-user-9", agentSlug: "a", ttlSeconds: 600 });
    const own = await result("sess-1", token);
    expect(own.next).toHaveBeenCalledOnce();
    expect(resultRun(own.res)).toMatchObject({ sid: "sess-1", uid: "claw-user-9", aslug: "a" });
    for (const [sessionId, t] of [["sess-1", undefined], ["sess-2", token]] as const) {
      const { res, next } = await result(sessionId, t);
      expect(next).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(401);
    }
  });

  it("still takes a token that expired within a day: a long or queued run's result isn't lost", async () => {
    const { mintSessionToken } = await import("../lib/session-tokens.js");
    const token = mintSessionToken({ sessionId: "sess-1", userId: "claw-user-9", ttlSeconds: 600 });
    const now = Date.now();
    const at = vi.spyOn(Date, "now");
    try {
      at.mockReturnValue(now + 600_000 + 23 * 3600_000);
      expect((await result("sess-1", token)).next).toHaveBeenCalledOnce();
      at.mockReturnValue(now + 600_000 + 25 * 3600_000);
      expect((await result("sess-1", token)).next).not.toHaveBeenCalled();
    } finally {
      at.mockRestore();
    }
  });
});

describe("refreshRunToken: a queued run's token", () => {
  afterEach(() => vi.useRealTimers());
  const start = Date.parse("2026-12-01T00:00:00Z");
  const at = (hours: number) => vi.setSystemTime(start + hours * 3600_000);

  it("is re-issued for 6 h with the same claims, but never past 30 h from its first", async () => {
    const { mintSessionToken, refreshRunToken, verifySessionToken } = await import("../lib/session-tokens.js");
    vi.useFakeTimers();
    at(0);
    const queued = mintSessionToken({ sessionId: "s1", userId: "u1", agentSlug: "a1", ttlSeconds: 6 * 3600 });
    at(8);
    expect(refreshRunToken(queued, "s2")).toEqual({ refused: "sid-mismatch" });
    const first = refreshRunToken(queued, "s1");
    if (!("token" in first)) throw new Error(first.refused);
    expect(verifySessionToken(first.token)).toMatchObject({ sid: "s1", uid: "u1", aslug: "a1", exp: start / 1000 + 14 * 3600, oiat: start / 1000 });
    at(28);
    const second = refreshRunToken(first.token, "s1");
    if (!("token" in second)) throw new Error(second.refused);
    expect(verifySessionToken(second.token)).toMatchObject({ exp: start / 1000 + 30 * 3600, oiat: start / 1000 });
    at(30);
    expect(refreshRunToken(second.token, "s1")).toEqual({ refused: "too-old" });
  });

  it("is not a callback's own short-lived token", async () => {
    const { mintSessionToken, refreshRunToken } = await import("../lib/session-tokens.js");
    expect(refreshRunToken(mintSessionToken({ sessionId: "s1", userId: "u1", ttlSeconds: 3600 }), "s1")).toEqual({ refused: "not-a-run-token" });
  });
});

describe("building the principal", () => {
  it("answers 503 when the database fails, instead of leaving the callback waiting", async () => {
    const { mintSessionToken } = await import("../lib/session-tokens.js");
    const { requireAgentRun, requireResultToken } = await import("./require-auth.js");
    const jit = await import("../lib/users-jit.js");
    vi.mocked(jit.userIdAliasesFor).mockRejectedValue(new Error("db down"));
    try {
      const token = mintSessionToken({ sessionId: "sess-1", userId: "claw-user-9", ttlSeconds: 600 });
      const callback = call({ "x-session-token": token });
      (callback.req as unknown as { body: unknown }).body = { sessionId: "sess-1" };
      await requireResultToken((r) => r.body?.sessionId)(callback.req, callback.res, callback.next);
      expect(callback.next).not.toHaveBeenCalled();
      expect(callback.res.status).toHaveBeenCalledWith(503);

      const tool = call({ "x-session-token": token, "x-service-assertion": runtimeAssertion() });
      await requireAgentRun(tool.req, tool.res, tool.next);
      expect(tool.next).not.toHaveBeenCalled();
      expect(tool.res.status).toHaveBeenCalledWith(503);

      const user = call({ "x-spaces-delegation": await delegation() });
      const { requireAuth } = await import("./require-auth.js");
      await requireAuth(user.req, user.res, user.next);
      expect(user.next).not.toHaveBeenCalled();
      expect(user.res.status).toHaveBeenCalledWith(503);
    } finally {
      vi.mocked(jit.userIdAliasesFor).mockImplementation(async (id: string) => [id]);
    }
  });

  it("carries the run token's workspace, across stacked gates", async () => {
    const { mintSessionToken } = await import("../lib/session-tokens.js");
    const { requireAgentRun, requireResultToken } = await import("./require-auth.js");
    const { principalOf } = await import("../acl/principal.js");
    const { prisma } = await import("../db.js");
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ orgId: "org-1" } as never);
    const token = mintSessionToken({ sessionId: "sess-1", userId: "claw-user-9", workspaceId: "ws-1", ttlSeconds: 600 });
    const { req, res, next } = call({ "x-session-token": token, "x-service-assertion": runtimeAssertion() });
    await requireAgentRun(req, res, next);
    expect(principalOf(req)).toMatchObject({ kind: "run", orgId: "org-1", workspaceId: "ws-1" });
    await requireResultToken(() => "sess-1")(req, res, next);
    expect(next).toHaveBeenCalledTimes(2);
    expect(principalOf(req)).toMatchObject({ kind: "run", orgId: "org-1", workspaceId: "ws-1" });
    vi.mocked(prisma.user.findUnique).mockReset();
  });

  it("reads a run's org and ids once per request, across stacked gates", async () => {
    const { mintSessionToken } = await import("../lib/session-tokens.js");
    const { requireAgentRun } = await import("./require-auth.js");
    const { principalOf } = await import("../acl/principal.js");
    const { prisma } = await import("../db.js");
    const jit = await import("../lib/users-jit.js");
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ orgId: "org-1" } as never);
    vi.mocked(prisma.user.findUnique).mockClear();
    vi.mocked(jit.userIdAliasesFor).mockClear();
    const token = mintSessionToken({ sessionId: "sess-1", userId: "claw-user-9", agentSlug: "a", ttlSeconds: 600 });
    const { req, res, next } = call({ "x-session-token": token, "x-service-assertion": runtimeAssertion() });
    await requireAgentRun(req, res, next);
    (req.headers as Record<string, string>)["x-service-assertion"] = runtimeAssertion();
    await requireAgentRun(req, res, next);
    expect(next).toHaveBeenCalledTimes(2);
    expect(principalOf(req)).toMatchObject({ kind: "run", userId: "claw-user-9", ids: ["claw-user-9"], orgId: "org-1", sessionId: "sess-1", agentSlug: "a" });
    // attachOrgContext's read per gate, and no second read of the same row for the principal.
    expect(prisma.user.findUnique).toHaveBeenCalledTimes(2);
    expect(jit.userIdAliasesFor).toHaveBeenCalledTimes(1);
    vi.mocked(prisma.user.findUnique).mockReset();
  });
});
