import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";

/**
 * SECURITY: the unsigned-S2S bypass on the webhook routes must be gone.
 *
 * `verifySpacesSignature`'s contract: "The webhook handler trusts payload
 * identity and can run agents with that user's credentials, so an unsigned or
 * invalid callback must never reach a downstream handler." Until 2026-09-15
 * both `POST /webhook/app/:spacesAppId` and `POST /webhook/:agentSlug`
 * skipped that verification entirely when the caller presented a valid
 * `x-s2s-key` and NO `x-xyne-signature` header (the 2026-08-10 TEMPORARY
 * bypass) — so any holder of the shared S2S key could invoke automation
 * dispatch without the per-app HMAC. Prod logs showed zero uses of the
 * bypass in its final 30 days, and it was removed.
 *
 * These tests wire the REAL webhookRouter, the REAL verifySpacesSignature
 * and the REAL constant-time s2sKeyMatches exactly like the production mount
 * (http/routes.ts:247 — no mount-level auth by design), mocking only the
 * module graph (config/db/repositories/crypto/redis/users-jit).
 */
const S2S_KEY = vi.hoisted(() => "test-s2s-key");

vi.mock("../config.js", () => ({
  CONFIG: {
    xyneClawS2sKey: S2S_KEY,
    internalUrl: "http://claw.invalid",
    encryptionKey: "test-encryption-key-32-bytes-aaaaaa",
    selfUrl: "https://auth.example.internal",
    xyneClawUrl: "http://claw.local",
    clawSseTransport: false,
    spacesDelegationPublicKeys: {},
  },
}));

vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
  createTraceId: () => "test-trace-id",
}));

vi.mock("../db.js", () => ({
  prisma: {
    agent: {
      // verifySpacesSignature agent lookups: a resolvable agent WITH a stored
      // (3-part GCM) secret, so verification reaches the signature-header
      // check instead of failing earlier on no_stored_secret.
      findFirst: vi.fn(async () => ({ id: "agent-1", signingSecret: "aa:bb:cc" })),
      findMany: vi.fn(async () => [{ id: "agent-1", signingSecret: "aa:bb:cc", orgId: "org-1" }]),
      findUnique: vi.fn(async () => ({ id: "agent-1", slug: "helper", orgId: "org-1", spacesAppId: "app-1" })),
    },
  },
}));

vi.mock("../repositories/index.js", () => ({
  agentRepository: {
    // On the vulnerable code the /app route's post-bypass dispatch misses
    // here (404) — proving the request got PAST signature verification.
    findBySpacesAppId: vi.fn(async () => null),
    findBySlug: vi.fn(async () => null),
    findByAppUserId: vi.fn(async () => null),
    findBySlugWithRelations: vi.fn(async () => null),
  },
  userRepository: { findFirst: vi.fn(async () => null), findUnique: vi.fn(async () => null) },
  userAgentConfigRepository: {},
  agentShareRepository: {},
  agentRunRepository: {},
  chatMessageRepository: {},
  agentChainWorkflowRepository: {},
  activeGoalRepository: {},
  experimentRepository: {},
  agentRequestRepository: {},
}));

vi.mock("../crypto.js", () => ({
  decrypt: vi.fn(() => "plaintext-test-secret"),
  encrypt: vi.fn(() => "aa:bb:cc"),
}));

const getConnection = vi.hoisted(() => vi.fn((): { set: () => Promise<null>; get: () => Promise<string> } => { throw new Error("no redis in test"); }));
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection,
  },
}));

vi.mock("../lib/spaces-event-replay.js", async (original) => {
  const actual = await original<typeof import("../lib/spaces-event-replay.js")>();
  return { ...actual, claimEventJti: vi.fn(actual.claimEventJti) };
});
vi.mock("../lib/users-jit.js", () => ({
  orgIdForSpacesUser: vi.fn(async () => null),
  ensureUserExists: vi.fn(async () => null),
  resolveClawUserIdForSpacesIdentity: vi.fn(async () => undefined),
}));
vi.mock("../lib/spaces-agent-client.js", async (original) => ({
  ...(await original<object>()),
  findAgentInstall: vi.fn(async () => ({ id: "install-1" })),
}));
vi.mock("../lib/spaces-bot.js", async (original) => ({ ...(await original<object>()), botUserIdFor: vi.fn(async () => "bot-1") }));

// servers.ts value-imports `Prisma` from @prisma/client (enum namespace),
// which requires the generated client; neither of its exports used by
// webhook.ts is exercised by these tests, so stub the module.
vi.mock("./servers.js", () => ({
  isVisibleToUser: vi.fn(() => true),
  parseConnectorMeta: vi.fn(() => ({})),
}));

vi.mock("./tools.js", () => ({
  buildAvailableToolsCatalog: vi.fn(() => ({})),
}));

// Several modules in webhook.ts's import graph (agent-widget-binding,
// spaces-db, goalRelooper, …) value-import from "@prisma/client", which
// requires the generated client; these tests never exercise those paths,
// so stub the package. Prisma.JsonNull and PrismaClient are the only
// runtime values the graph touches at module scope.
vi.mock("@prisma/client", () => ({
  Prisma: { JsonNull: Symbol("JsonNull"), defineExtension: (x: unknown) => x },
  PrismaClient: class MockPrismaClient {},
}));

// storageService instantiates a GCS client at module scope (needs a real
// bucket config); webhook.ts's graph only pulls it in transitively and these
// tests never touch storage.
vi.mock("../services/storageService.js", () => ({
  gcsService: {
    uploadFile: vi.fn(async () => ({})),
    getSignedUrl: vi.fn(async () => "https://storage.invalid/signed"),
    downloadFile: vi.fn(async () => Buffer.alloc(0)),
    deleteFile: vi.fn(async () => undefined),
  },
}));

vi.mock("../lib/spaces-delegation.js", async (original) => {
  const real = await original<typeof import("../lib/spaces-delegation.js")>();
  return { ...real, verifySpacesEvent: vi.fn(real.verifySpacesEvent) };
});

import { verifySpacesEvent } from "../lib/spaces-delegation.js";
import { resolveClawUserIdForSpacesIdentity } from "../lib/users-jit.js";
import { claimEventJti } from "../lib/spaces-event-replay.js";
import { webhookRouter } from "./webhook.js";

let baseUrl: string;
let server: ReturnType<typeof express>;

beforeAll(async () => {
  server = express();
  // main.ts sets req.rawBody via the json `verify` callback — the HMAC runs
  // over these exact bytes, so the test app must do the same.
  server.use(
    express.json({
      verify: (req: express.Request, _res: express.Response, buf: Buffer) => {
        (req as unknown as { rawBody?: Buffer }).rawBody = Buffer.from(buf);
      },
    }),
  );
  server.use("/webhook", webhookRouter);
  const listener = server.listen(0);
  await new Promise<void>((resolve) => listener.on("listening", resolve));
  const address = listener.address();
  const port = typeof address === "object" && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
  // Keep the handle for afterAll.
  (server as unknown as { _listener: unknown })._listener = listener;
});

afterAll(async () => {
  const listener = (server as unknown as { _listener?: { close: (cb: () => void) => void } })._listener;
  if (listener) await new Promise<void>((resolve) => listener.close(() => resolve()));
});

describe("Spaces webhooks: only the signed agent-app route remains", () => {
  const post = (path: string, headers: Record<string, string> = {}, body: object = { task: "run the thing" }) =>
    fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });

  it("the old HMAC app webhook and agent-slug routes are gone, even with a valid s2s key or a signature", async () => {
    // /webhook/app/:appId takes only a Spaces event token: an s2s key or an HMAC signature is no proof.
    expect((await post("/webhook/app/app-1", { "x-s2s-key": S2S_KEY })).status).toBe(401);
    expect((await post("/webhook/app/app-1", { "x-s2s-key": S2S_KEY, "x-xyne-signature": "deadbeef" })).status).toBe(401);
    expect((await post("/webhook/agent/p1", { "x-s2s-key": S2S_KEY })).status).toBe(404);
    expect((await post("/webhook/legacy-agent", { "x-s2s-key": S2S_KEY })).status).toBe(404);
    expect((await post("/webhook/legacy-agent")).status).toBe(404);
  });

  it("the agent route rejects a caller without a Spaces event token, s2s key or not", async () => {
    for (const headers of [{ "x-s2s-key": S2S_KEY }, {}, { "x-spaces-event": "not-a-token" }]) {
      const res = await post("/webhook/app/app-1", headers);
      expect(res.status).toBe(401);
      expect(((await res.json()) as { error?: string }).error).toBe("invalid event token");
    }
  });

  it("the agent route takes an event token once: 401 when used before, held while Redis can't say", async () => {
    const event = { jti: "j1", purpose: "event", spacesUserId: "u1", workspaceId: "ws-1" } as never;
    vi.mocked(verifySpacesEvent).mockResolvedValueOnce(event).mockResolvedValueOnce(event);
    getConnection.mockReturnValueOnce({ set: async () => null, get: async () => "another call's value" });
    const used = await post("/webhook/app/app-1");
    expect([used.status, await used.json()]).toEqual([401, { success: false, error: "event replayed" }]);

    // No Redis at first, then it answers.
    getConnection.mockImplementationOnce(() => { throw new Error("down"); }).mockReturnValueOnce({ set: async () => null, get: async () => "another call's value" });
    const held = await post("/webhook/app/app-1");
    expect([held.status, await held.json()]).toEqual([401, { success: false, error: "event replayed" }]);
  });

  it("looks an event's sender up once: one with no account starts nothing", async () => {
    vi.mocked(verifySpacesEvent).mockResolvedValueOnce({ jti: "j3", purpose: "event", spacesUserId: "u1", workspaceId: "ws-1" } as never);
    vi.mocked(claimEventJti).mockResolvedValueOnce("fresh" as never);
    const payload = { userId: "u1", workspaceId: "ws-1", channelId: "ch", conversationId: "c" };
    const res = await post("/webhook/app/app-1", {}, { eventType: "APP_MENTIONED", payload });
    expect([res.status, await res.json()]).toEqual([200, { success: true }]);
    // Before and after creating the account, in the event's workspace; never again without it.
    expect(vi.mocked(resolveClawUserIdForSpacesIdentity).mock.calls).toEqual([["u1", "ws-1"], ["u1", "ws-1"]]);
  });

  it("the agent route answers 503 when Redis can't say for two minutes", async () => {
    vi.mocked(verifySpacesEvent).mockResolvedValueOnce({ jti: "j2", purpose: "event", spacesUserId: "u1", workspaceId: "ws-1" } as never);
    vi.mocked(claimEventJti).mockResolvedValueOnce("unavailable");
    expect((await post("/webhook/app/app-1")).status).toBe(503);
    expect(claimEventJti).toHaveBeenLastCalledWith("j2", 120_000);
  });
});
