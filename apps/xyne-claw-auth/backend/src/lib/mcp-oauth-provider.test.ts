import { createHash, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../config.js", () => ({
  CONFIG: {
    sessionSigningKey: randomBytes(32),
    encryptionKey: randomBytes(32),
    spacesAppUrl: "https://dashboard.test/",
    selfUrl: "http://localhost:3003",
    frontendUrl: "http://localhost:5174/claw/",
  },
}));
const db = vi.hoisted(() => ({
  prisma: {
    mcpServer: { findUnique: async () => ({ id: "srv" }) },
    user: { findUnique: async () => ({ orgId: "org-1" }) },
    userMcpConnection: { upsert: vi.fn(async () => ({})) },
  },
}));
vi.mock("../db.js", () => db);
// Redis as a map: set/get/del and the get+del transaction lib/oauth-state.ts uses.
const store = vi.hoisted(() => new Map<string, string>());
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      set: async (k: string, v: string) => void store.set(k, v),
      get: async (k: string) => store.get(k) ?? null,
      del: async (k: string) => Number(store.delete(k)),
      multi: () => {
        const ops: Array<() => [null, unknown]> = [];
        const tx = {
          get: (k: string) => (ops.push(() => [null, store.get(k) ?? null]), tx),
          del: (k: string) => (ops.push(() => [null, Number(store.delete(k))]), tx),
          exec: async () => ops.map((op) => op()),
        };
        return tx;
      },
    }),
  },
}));
const auth = vi.hoisted(() => ({
  signedInUserId: vi.fn<() => Promise<string | undefined | "unavailable">>(),
  verifiedUser: vi.fn<() => { userId: string; via: string } | undefined>(),
}));
vi.mock("../middleware/require-auth.js", () => auth);
vi.mock("../acl/guard.js", async (original) => ({ ...(await original<object>()), guard: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock("./users-jit.js", () => ({ resolveCanonicalUserIdOrSelf: async (id: string) => id === "spaces-alias" ? "u-owner" : id, userIdAliasesFor: async (id: string) => [id] }));
// The data plane begins a sign-in and exchanges its code; claw-auth only gets ciphertext.
const plane = vi.hoisted(() => ({
  DataPlaneError: class extends Error {
    constructor(readonly status: number, message: string, readonly reason?: string) {
      super(message);
    }
  },
  connectionActor: async (userId: string) => ({ orgId: "org-1", userId }),
  credentialIntakeKey: async () => ({ keyId: "k", publicKey: "p" }),
  startConnectorGrant: vi.fn(async (_actor: unknown, _credential: unknown, input: { serverType: string; redirectUri: string; state: string }) => ({
    flow: `flow-${input.state}`,
    url: `https://provider.test/authorize?state=${input.state}&redirect_uri=${encodeURIComponent(input.redirectUri)}`,
  })),
  finishConnectorGrant: vi.fn(async (..._args: unknown[]) => "sealed-tokens"),
}));
vi.mock("./data-plane.js", () => plane);
vi.mock("../middleware/rate-limiters.js", () => ({ oauthLimiter: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock("../crypto.js", () => ({ encrypt: () => ({ ciphertext: "c", iv: "i", authTag: "a" }) }));
vi.mock("../tool-sync.js", () => ({ recordServerTools: vi.fn() }));
vi.mock("../mcp/runner.js", () => ({ evictSession: vi.fn(async () => {}) }));

process.env["ENCRYPTION_KEY"] ||= randomBytes(32).toString("hex");

const { createMcpOAuthProvider } = await import("./mcp-oauth-provider.js");
const { finishFromApp, oauthFinishRouter } = await import("./oauth-state.js");
const { asyncHandler, errorMiddleware } = await import("./http.js");
const express = (await import("express")).default;

const server = { name: "T", url: "https://x/", description: "d" };
const confidential = createMcpOAuthProvider({ type: "conf", server });
const publicClient = createMcpOAuthProvider({ type: "pub", server });

describe("createMcpOAuthProvider — exports", () => {
  it("links to the dashboard connector for browser approval", async () => {
    const { connectorDashboard } = await import("./oauth-token-endpoint.js");
    expect(connectorDashboard("google", "ws")).toBe("https://dashboard.test/ws/ai/library/mcp/google");
  });

  it("relays the browser proof with the connector and its owner", async () => {
    await confidential.provider.authorize!("spaces-alias", { deviceSignature: "proof" });
    expect(plane.startConnectorGrant).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "u-owner" }),
      expect.objectContaining({ user: "u-owner" }),
      expect.objectContaining({ serverType: "conf", deviceSignature: "proof" }),
    );
  });

  it("names the credential to sign for, and starts nothing without a signature", async () => {
    plane.startConnectorGrant.mockClear();
    const app = express();
    app.use(express.json(), confidential.router, errorMiddleware);
    const listening = app.listen(0);
    try {
      await new Promise((r) => listening.once("listening", r));
      const url = `http://127.0.0.1:${(listening.address() as { port: number }).port}/spaces-alias/oauth/conf`;
      const { data: intake } = (await (await fetch(`${url}/intake`)).json()) as { data: { org: string; user: string; path: string } };
      expect(intake).toMatchObject({ org: "org-1", user: "u-owner", path: "creds/mcp/user/srv", kind: "mcp:conf" });

      const start = (body: object) => fetch(`${url}/authorize`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect((await start({})).status).toBe(409);
      expect(plane.startConnectorGrant).not.toHaveBeenCalled();
      expect((await start({ deviceSignature: "d.p.s" })).status).toBe(200);
      expect(plane.startConnectorGrant).toHaveBeenCalledWith(
        expect.anything(),
        { org: intake.org, user: intake.user, path: intake.path },
        expect.objectContaining({ deviceSignature: "d.p.s" }),
      );
    } finally {
      listening.close();
    }
  });

  it("returns a router, callbackRouter, and a provider keyed by type", () => {
    expect(typeof confidential.router).toBe("function");
    expect(typeof confidential.callbackRouter).toBe("function");
    expect(confidential.provider.serverType).toBe("conf");
    expect(publicClient.provider.serverType).toBe("pub");
  });
});

describe("createMcpOAuthProvider — sign-in finishes only for the person who started it", () => {
  const RETURN = "http://localhost:5173/claw/v3/mcp";
  const sealed = { encryptedCreds: "sealed-tokens", iv: null, authTag: null };
  const STORED = {
    where: { userId_mcpServerId: { userId: "u-owner", mcpServerId: "srv" } },
    create: { userId: "u-owner", mcpServerId: "srv", ...sealed },
    update: sealed,
  };
  let base = "";
  let close = () => {};

  beforeEach(async () => {
    store.clear();
    db.prisma.userMcpConnection.upsert.mockClear();
    plane.finishConnectorGrant.mockClear();
    const app = express();
    app.use("/claw/api/v1", confidential.callbackRouter);
    app.use("/claw/api/v1", oauthFinishRouter);
    app.post("/claw/api/v1/oauth/finish/:id", express.json(), asyncHandler(finishFromApp));
    app.use(errorMiddleware);
    const listening = app.listen(0);
    await new Promise((r) => listening.once("listening", r));
    base = `http://127.0.0.1:${(listening.address() as { port: number }).port}`;
    close = () => listening.close();
  });
  afterEach(() => close());

  function callback(query: string): Promise<Response> {
    return fetch(`${base}/claw/api/v1/conf/callback?${query}`, { redirect: "manual" });
  }

  /** Starts a sign-in for `userId` and brings the browser back from the provider: where the
   *  callback page sends it, and the cookie that browser now holds. */
  async function consent(userId: string, app?: { scheme: string; proof: string }): Promise<{ state: string; finish: string; cookie: string }> {
    const authUrl = new URL(await confidential.provider.authorize!(userId, { deviceSignature: "proof", returnTo: RETURN, app }));
    expect(authUrl.searchParams.get("redirect_uri")).toBe("http://localhost:3003/claw/api/v1/conf/callback");
    const state = authUrl.searchParams.get("state")!;
    const page = await callback(`code=the-code&state=${state}`);
    expect(page.status).toBe(200);
    const href = /http-equiv="refresh" content="0;url=([^"]+)"/.exec(await page.text())![1]!;
    const cookie = page.headers.get("set-cookie")!.split(";")[0]!;
    return { state, finish: new URL(href, `${base}/claw/api/v1/conf/callback`).toString(), cookie };
  }

  function open(finish: string, cookie?: string): Promise<Response> {
    return fetch(finish, { redirect: "manual", headers: cookie ? { cookie } : {} });
  }

  it("connects the account for the signed-in person who started it, once", async () => {
    const { state, finish, cookie } = await consent("u-owner");
    expect(new URL(finish).pathname).toMatch(/^\/claw\/api\/v1\/oauth\/finish\/[A-Za-z0-9_-]{43}$/);
    expect(db.prisma.userMcpConnection.upsert).not.toHaveBeenCalled();
    auth.signedInUserId.mockResolvedValue("u-owner");
    const done = await open(finish, cookie);
    expect(done.status).toBe(302);
    expect(done.headers.get("location")).toBe(`${RETURN}?conf_connected=true`);
    expect(db.prisma.userMcpConnection.upsert).toHaveBeenCalledWith(STORED);
    expect(plane.finishConnectorGrant).toHaveBeenCalledWith(
      { orgId: "org-1", userId: "u-owner" },
      { org: "org-1", user: "u-owner", path: "creds/mcp/user/srv" },
      { serverType: "conf", flow: `flow-${state}`, code: "the-code" },
    );

    expect((await open(finish, cookie)).status).toBe(410);
    expect((await callback(`code=other&state=${state}`)).headers.get("location")).toContain("conf_error=invalid_state");
  });

  it("refuses a sign-in someone else started and connects nothing", async () => {
    const { finish, cookie } = await consent("u-attacker");
    auth.signedInUserId.mockResolvedValue("u-victim");
    expect((await open(finish, cookie)).status).toBe(403);
    // Spent: the sender can't finish it afterwards either.
    auth.signedInUserId.mockResolvedValue("u-attacker");
    expect((await open(finish, cookie)).status).toBe(410);
    expect(plane.finishConnectorGrant).not.toHaveBeenCalled();
    expect(db.prisma.userMcpConnection.upsert).not.toHaveBeenCalled();
  });

  it("refuses a finish link opened in a browser that didn't come back from the provider", async () => {
    // The sender consented with their own account in a sign-in started for the victim, then sent
    // the victim the finish link: the victim's browser has the right session but not the cookie.
    const { finish } = await consent("u-victim");
    auth.signedInUserId.mockResolvedValue("u-victim");
    expect((await open(finish)).status).toBe(403);
    expect((await open(finish, `xyne_claw_oauth_finish=${"B".repeat(43)}`)).status).toBe(410);
    expect(db.prisma.userMcpConnection.upsert).not.toHaveBeenCalled();
  });

  it("asks a browser with no Spaces session to sign in, and keeps the sign-in until it does", async () => {
    const { finish, cookie } = await consent("u-owner");
    auth.signedInUserId.mockResolvedValue(undefined);
    expect((await open(finish, cookie)).status).toBe(401);
    auth.signedInUserId.mockResolvedValue("unavailable");
    expect((await open(finish, cookie)).status).toBe(503);
    expect(db.prisma.userMcpConnection.upsert).not.toHaveBeenCalled();
    auth.signedInUserId.mockResolvedValue("u-owner");
    expect((await open(finish, cookie)).headers.get("location")).toBe(`${RETURN}?conf_connected=true`);
  });

  it("sends a failed token exchange back to the starting page as an error", async () => {
    const { finish, cookie } = await consent("u-owner");
    plane.finishConnectorGrant.mockRejectedValueOnce(new plane.DataPlaneError(502, "x", "token-exchange-failed"));
    auth.signedInUserId.mockResolvedValue("u-owner");
    expect((await open(finish, cookie)).headers.get("location")).toBe(`${RETURN}?conf_error=token_exchange_failed`);
    expect(db.prisma.userMcpConnection.upsert).not.toHaveBeenCalled();
  });

  it("reports a provider refusal by its RFC 6749 code only, and spends the state", async () => {
    const state = new URL(await confidential.provider.authorize!("u-owner", { deviceSignature: "proof", returnTo: RETURN })).searchParams.get("state")!;
    expect((await callback(`error=Call+555-0100+to+unlock&state=${state}`)).headers.get("location")).toBe(`${RETURN}?conf_error=provider_error`);
    expect((await callback(`code=c&state=${state}`)).headers.get("location")).toContain("conf_error=invalid_state");
    const denied = new URL(await confidential.provider.authorize!("u-owner", { deviceSignature: "proof", returnTo: RETURN })).searchParams.get("state")!;
    expect((await callback(`error=access_denied&state=${denied}`)).headers.get("location")).toBe(`${RETURN}?conf_error=access_denied`);
  });

  it("refuses a callback with an unknown state, or one started for another connector", async () => {
    expect((await callback(`code=c&state=${"A".repeat(43)}`)).headers.get("location")).toContain("conf_error=invalid_state");
    const other = new URL(await publicClient.provider.authorize!("u-owner", { deviceSignature: "proof" })).searchParams.get("state")!;
    expect((await callback(`code=c&state=${other}`)).headers.get("location")).toContain("conf_error=invalid_state");
  });

  describe("the desktop app finishing a sign-in its system browser handed back", () => {
    const secret = "app-kept-secret";
    const proof = createHash("sha256").update(secret).digest("base64url");
    const app = { scheme: "xyne-spaces-dev", proof };

    function finishInApp(finish: string, body: unknown): Promise<Response> {
      return fetch(finish, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    }

    it("hands the sign-in to the app by deep link, and the app finishes it with its session and the secret", async () => {
      const { finish, cookie } = await consent("u-owner", app);
      auth.signedInUserId.mockResolvedValue(undefined);
      const page = await open(finish, cookie);
      expect(page.status).toBe(401);
      const id = new URL(finish).pathname.split("/").pop()!;
      expect(await page.text()).toContain(`xyne-spaces-dev://oauth/finish?id=${id}&amp;proof=${proof}`);

      auth.verifiedUser.mockReturnValue({ userId: "u-owner", via: "session" });
      const done = await finishInApp(finish, { secret });
      expect(await done.json()).toMatchObject({ data: { serverType: "conf", connected: true } });
      expect(db.prisma.userMcpConnection.upsert).toHaveBeenCalledWith(STORED);
      expect((await finishInApp(finish, { secret })).status).toBe(410);
    });

    it("refuses without the secret this app kept, or for a sign-in no app started", async () => {
      auth.verifiedUser.mockReturnValue({ userId: "u-owner", via: "session" });
      const { finish } = await consent("u-owner", app);
      expect((await finishInApp(finish, { secret: "guess" })).status).toBe(403);
      expect((await finishInApp(finish, {})).status).toBe(403);
      const web = await consent("u-owner");
      expect((await finishInApp(web.finish, { secret })).status).toBe(403);
      expect(db.prisma.userMcpConnection.upsert).not.toHaveBeenCalled();
    });

    it("refuses an app signed in as someone else, and a caller that isn't a session", async () => {
      const { finish } = await consent("u-owner", app);
      auth.verifiedUser.mockReturnValue({ userId: "u-owner", via: "delegation" });
      expect((await finishInApp(finish, { secret })).status).toBe(401);
      auth.verifiedUser.mockReturnValue({ userId: "u-other", via: "session" });
      expect((await finishInApp(finish, { secret })).status).toBe(403);
      auth.verifiedUser.mockReturnValue({ userId: "u-owner", via: "session" });
      expect((await finishInApp(finish, { secret })).status).toBe(410);
      expect(db.prisma.userMcpConnection.upsert).not.toHaveBeenCalled();
    });

    it("ignores a malformed app hand-back at start", async () => {
      const { finish, cookie } = await consent("u-owner", { scheme: "javascript", proof });
      auth.signedInUserId.mockResolvedValue(undefined);
      expect(await (await open(finish, cookie)).text()).toContain("Sign in to Spaces to finish");
    });
  });
});
