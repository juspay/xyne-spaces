import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";

process.env["ENCRYPTION_KEY"] = "00".repeat(32);

const state = vi.hoisted(() => ({
  clawUserId: undefined as string | undefined,
  config: {
    xyneClawS2sKey: "s2s-secret",
    spacesInternalUrl: "http://spaces.local",
    encryptionKey: Buffer.from("00".repeat(32), "hex"),
  },
}));

vi.mock("../config.js", () => ({
  CONFIG: state.config,
}));

vi.mock("../lib/users-jit.js", () => ({
  ensureUserExists: vi.fn(async () => undefined),
  resolveClawUserIdForSpacesIdentity: vi.fn(async () => state.clawUserId),
}));

vi.mock("../lib/service-assertion.js", async (original) => ({
  ...(await original<typeof import("../lib/service-assertion.js")>()),
  serviceAuthHeaders: () => ({ "x-service-assertion": "signed" }),
}));

vi.mock("../db.js", () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    orgMember: { findUnique: vi.fn() },
  },
}));

vi.mock("../logger.js", () => ({
  createLogger: () => ({
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  }),
}));

describe("x-spaces-* header trust boundary", () => {
  beforeEach(() => {
    state.clawUserId = undefined;
  });

  it("strips forged x-spaces-* headers, and an old CLI token no longer authenticates", async () => {
    const { requireAuth } = await import("./require-auth.js");
    const req = {
      headers: {
        authorization: "Bearer xyne_cli_real",
        "x-spaces-user-id": "victim-spaces-id",
        "x-spaces-workspace-id": "victim-workspace",
        "x-spaces-org-member-id": "victim-member",
      },
    } as unknown as Request;
    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    } as unknown as Response;
    const next: NextFunction = vi.fn();

    await requireAuth(req, res, next);

    // CLI and service tokens were removed: the bearer names no one.
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
    expect(req.headers["x-user-id"]).toBeUndefined();
    // The forged trust-bearing headers must NOT survive entry; only verified
    // branches (cookie /me success, or a validated S2S key) may stamp them.
    expect(req.headers["x-spaces-user-id"]).toBeUndefined();
    expect(req.headers["x-spaces-workspace-id"]).toBeUndefined();
    expect(req.headers["x-spaces-org-member-id"]).toBeUndefined();

    // Concretely: the pin/alias helpers must not treat the forged id as verified.
    const { matchesAuthenticatedUserId, getRequesterAliases } = await import("./pin-user-id-param.js");
    expect(matchesAuthenticatedUserId(req, "victim-spaces-id")).toBe(false);
    expect(getRequesterAliases(req)).toEqual([]);
  });

  it("an old shared key can no longer pin x-spaces-* identity", async () => {
    state.clawUserId = "claw-canonical-1";
    const { requireAuth } = await import("./require-auth.js");
    const req = {
      headers: {
        "x-s2s-key": "s2s-secret",
        "x-user-id": "ws-member-1",
        "x-spaces-user-id": "ws-member-1",
        "x-spaces-workspace-id": "ws-1",
      },
    } as unknown as Request;
    const res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    } as unknown as Response;
    const next: NextFunction = vi.fn();

    await requireAuth(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
    expect(req.headers["x-user-id"]).toBeUndefined();
    expect(req.headers["x-spaces-user-id"]).toBeUndefined();
  });
});

/**
 * A cookie-authed `/claw/*` request that could not be VERIFIED must never come
 * back as 401.
 *
 * The dashboard's axios interceptor (apps/dashboard/src/services/clients/
 * apiClient.ts) treats any 401 from its own origin as session expiry: it calls
 * clearAuthTokens() and redirects to /auth. Because `/claw/*` is served from the
 * same host as Spaces, a claw-auth 401 caused by nothing worse than a slow
 * /api/auth/me logged real users out. Prod showed 417 such 401s in 6h clustered
 * at p50 5007ms — exactly the identity-lookup timeout.
 *
 * So: upstream timeout / unreachable / 5xx => 503. Only Spaces actually saying
 * "not you" (or no cookie at all) is a 401.
 */
describe("requireAuth: unverifiable identity is 503, not 401", () => {
  const COOKIE = { headers: { cookie: "xyne_last_workspace=ws-1; xyne_claw_ws-1_token=claw-session" } } as unknown as Request;

  function mockRes(): Response & { _status?: number; _body?: unknown } {
    const res = {
      _status: undefined as number | undefined,
      _body: undefined as unknown,
      setHeader: vi.fn(),
      status: vi.fn(function (this: { _status?: number }, code: number) {
        this._status = code;
        return this as unknown as Response;
      }),
      json: vi.fn(function (this: { _body?: unknown }, body: unknown) {
        this._body = body;
        return this as unknown as Response;
      }),
    };
    return res as unknown as Response & { _status?: number; _body?: unknown };
  }

  it("returns 503 when /api/auth/me times out", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      const err = new Error("The operation was aborted due to timeout");
      err.name = "TimeoutError";
      throw err;
    }));
    const { requireAuth } = await import("./require-auth.js");
    const res = mockRes();
    const next: NextFunction = vi.fn();

    await requireAuth({ ...COOKIE, headers: { ...COOKIE.headers } } as Request, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res._status).toBe(503);
    expect((res._body as { code?: string }).code).toBe("AUTH_UPSTREAM_UNAVAILABLE");
    expect(res.setHeader).toHaveBeenCalledWith("Retry-After", "1");
    vi.unstubAllGlobals();
  });

  it("returns 503 when /api/auth/me answers 5xx", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503 })));
    const { requireAuth } = await import("./require-auth.js");
    const res = mockRes();
    const next: NextFunction = vi.fn();

    await requireAuth({ ...COOKIE, headers: { ...COOKIE.headers } } as Request, res, next);

    expect(res._status).toBe(503);
    vi.unstubAllGlobals();
  });

  it("still returns 401 when Spaces actively rejects the session", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ code: "TOKEN_INVALID" }, { status: 401 })));
    const { requireAuth } = await import("./require-auth.js");
    const res = mockRes();
    const next: NextFunction = vi.fn();

    await requireAuth({ ...COOKIE, headers: { ...COOKIE.headers } } as Request, res, next);

    expect(res._status).toBe(401);
    vi.unstubAllGlobals();
  });

  it("returns 503 when Spaces refuses claw-auth itself, not the user", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "unauthorized" }, { status: 401 })));
    const { requireAuth } = await import("./require-auth.js");
    const res = mockRes();
    await requireAuth({ ...COOKIE, headers: { ...COOKIE.headers } } as Request, res, vi.fn());
    expect(res._status).toBe(503);
    vi.unstubAllGlobals();
  });

  it("sends Spaces the Claw session token with claw-auth's assertion, and no cookie", async () => {
    const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) => ({ ok: false, status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    const { requireAuth } = await import("./require-auth.js");
    await requireAuth({ ...COOKIE, headers: { ...COOKIE.headers } } as Request, mockRes(), vi.fn());
    const sent = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(sent.get("x-xyne-claw-session")).toBe("claw-session");
    expect(sent.get("x-service-assertion")).toBeTruthy();
    expect(sent.get("cookie")).toBeNull();
    vi.unstubAllGlobals();
  });

  it("a Spaces session cookie signs nobody in, and never leaves claw-auth", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { requireAuth } = await import("./require-auth.js");
    const res = mockRes();
    const next: NextFunction = vi.fn();
    await requireAuth(
      { headers: { cookie: "xyne_last_workspace=ws-1; xyne_ws_ws-1_token=spaces-session" } } as unknown as Request,
      res,
      next,
    );
    expect(next).not.toHaveBeenCalled();
    expect(res._status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("still returns 401 when there is no cookie at all", async () => {
    const { requireAuth } = await import("./require-auth.js");
    const res = mockRes();
    const next: NextFunction = vi.fn();

    await requireAuth({ headers: {} } as unknown as Request, res, next);

    expect(res._status).toBe(401);
  });

  it("an old shared key does not get past a Spaces outage: 503 like any caller", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      const err = new Error("timeout");
      err.name = "TimeoutError";
      throw err;
    }));
    const { requireAuth } = await import("./require-auth.js");
    const res = mockRes();
    const next: NextFunction = vi.fn();

    await requireAuth(
      { headers: { cookie: "xyne_last_workspace=ws-1; xyne_claw_ws-1_token=claw-session", "x-s2s-key": "s2s-secret" } } as unknown as Request,
      res,
      next,
    );

    expect(next).not.toHaveBeenCalled();
    expect(res._status).toBe(503);
    vi.unstubAllGlobals();
  });
});
