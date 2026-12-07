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
/** Populated in beforeAll with a real ES256 public key, so the signed-event
 *  tests below verify against the REAL verifier rather than a stub. */
const keys = vi.hoisted(() => ({ spaces: {} as Record<string, string> }));
/** Observability for the route's three ingress outcomes. */
const probes = vi.hoisted(() => ({
  resolvedAgent: [] as unknown[],
  primed: [] as unknown[],
  startRun: [] as unknown[],
}));

vi.mock("../config.js", () => ({
  CONFIG: {
    xyneClawS2sKey: S2S_KEY,
    internalUrl: "http://claw.invalid",
    encryptionKey: "test-encryption-key-32-bytes-aaaaaa",
    selfUrl: "https://auth.example.internal",
    xyneClawUrl: "http://claw.local",
    clawSseTransport: false,
    spacesAppUrl: "https://spaces.invalid",
    get spacesDelegationPublicKeys() {
      return keys.spaces;
    },
  },
}));

vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
  createTraceId: () => "test-trace-id",
}));

vi.mock("../db.js", () => ({
  prisma: {
    agent: {
      // The event ingress reads the agent twice: slug+orgId inside the actor
      // resolver, then the full row for res.locals.clawAgentRow.
      findUnique: vi.fn(async () => ({
        id: "agent-1",
        slug: "helper",
        name: "Helper",
        orgId: "org-1",
        spacesAppId: null,
        isDefault: false,
        signingSecret: "aa:bb:cc",
      })),
      // verifySpacesSignature agent lookups: a resolvable agent WITH a stored
      // (3-part GCM) secret, so verification reaches the signature-header
      // check instead of failing earlier on no_stored_secret.
      findFirst: vi.fn(async () => ({ id: "agent-1", signingSecret: "aa:bb:cc" })),
      findMany: vi.fn(async () => [{ id: "agent-1", signingSecret: "aa:bb:cc", orgId: "org-1" }]),
    },
  },
}));

vi.mock("../repositories/index.js", () => {
  // The repositories the assertions depend on are explicit; everything else the
  // 580-line dispatch tail touches is auto-stubbed to an empty result so the
  // request can reach the run boundary. This cannot manufacture a pass for the
  // actor assertion below: a sealed actor is only producible by the real
  // resolver, and any stub object fails isVerifiedActor by identity.
  const explicit: Record<string, unknown> = {
    agentRepository: {
      // On the vulnerable code the /app route's post-bypass dispatch misses
      // here (404) — proving the request got PAST signature verification.
      findBySpacesAppId: vi.fn(async () => null),
      findBySlug: vi.fn(async () => null),
      findByAppUserId: vi.fn(async () => null),
      findBySlugWithRelations: vi.fn(async () => null),
    },
    userRepository: {
      findFirst: vi.fn(async () => null),
      findUnique: vi.fn(async () => null),
      findById: vi.fn(async () => ({ id: "u-1", email: "u1@example.invalid" })),
    },
  };
  const emptyRepo = new Proxy(
    {},
    { get: () => vi.fn(async () => null) },
  );
  return new Proxy(explicit, {
    get: (t, k: string) => (k in t ? t[k] : emptyRepo),
    has: () => true,
  });
});

vi.mock("../crypto.js", () => ({
  decrypt: vi.fn(() => "plaintext-test-secret"),
  encrypt: vi.fn(() => "aa:bb:cc"),
}));

// A small in-memory Redis. `set ... NX` is implemented for real because the
// event-replay claim depends on it: the replay test below must see the second
// delivery of a jti rejected, which is Redis semantics, not a stub's.
vi.mock("../redis.js", () => {
  const store = new Map<string, string>();
  const known: Record<string, (...a: never[]) => unknown> = {
    set: async (...a: unknown[]) => {
      const [key, value] = a as [string, string];
      if (a.includes("NX") && store.has(key)) return null;
      store.set(key, value);
      return "OK";
    },
    get: async (...a: unknown[]) => store.get((a as [string])[0]) ?? null,
    del: async (...a: unknown[]) => (store.delete((a as [string])[0]) ? 1 : 0),
    exists: async (...a: unknown[]) => (store.has((a as [string])[0]) ? 1 : 0),
    incr: async (...a: unknown[]) => {
      const k = (a as [string])[0];
      const n = Number(store.get(k) ?? 0) + 1;
      store.set(k, String(n));
      return n;
    },
    lrange: async () => [],
    keys: async () => [],
    smembers: async () => [],
    zrange: async () => [],
    hgetall: async () => ({}),
  } as Record<string, (...a: never[]) => unknown>;
  const connection = new Proxy(known, {
    get: (t, k: string) => (k in t ? t[k] : async () => null),
    has: () => true,
  });
  return { redisService: { getConnection: () => connection } };
});

vi.mock("../lib/users-jit.js", () => ({
  orgIdForSpacesUser: vi.fn(async () => null),
  ensureUserExists: vi.fn(async () => null),
  resolveClawUserIdForSpacesIdentity: vi.fn(async () => "u-1"),
  spacesUserIdForClawUser: vi.fn(async () => "spaces-u1"),
}));

// The principal directory and the on-behalf-of token exchange: real network and
// Redis work, stubbed. `primeAgentAuthFromEvent` is recorded because the route
// must still perform the exchange for an IGNORED event.
vi.mock("../lib/spaces-agent-client.js", () => ({
  findPrincipalById: vi.fn(async () => ({
    id: "p-1",
    workspaceId: "ws-1",
    orgId: "org-1",
    clawAgentId: "agent-1",
    name: "Helper",
    botUserId: "bot-1",
    status: "ACTIVE",
  })),
  primeAgentAuthFromEvent: vi.fn(async (ev: unknown) => {
    probes.primed.push(ev);
    return null;
  }),
  getSpacesAuthForAgent: vi.fn(async () => null),
  getAgentAuth: vi.fn(async () => null),
}));

// Provider resolution reads several credential tables; it decides which model a
// run uses and has nothing to do with the ingress under test.
vi.mock("../lib/provider-resolution.js", () => ({
  resolveProvidersForDispatch: vi.fn(async () => ({
    runtimeProviderOrder: [],
    providerConfigs: {},
    providerScope: {},
    subagentProviderMode: "inherit",
    userDeferredToAgent: false,
    agentProviderOrder: [],
    mentionSpeed: "default",
  })),
  personalProviderDispatch: vi.fn(() => ({})),
}));

// Reached ONLY after the ingress hands the request to handleWebhook, so it is
// the probe for "this event got past the door" vs "it was ignored at the door".
vi.mock("../lib/resolved-agent.js", () => ({
  toResolvedAgent: vi.fn(async (row: { id: string; slug: string; orgId: string }) => {
    probes.resolvedAgent.push(row);
    return {
      id: row.id,
      slug: row.slug,
      name: row.slug,
      orgId: row.orgId,
      spacesAppId: null,
      spacesAppUserId: "bot-1",
      isDefault: false,
      bot: { clawAgentId: row.id, workspaceId: "ws-1" },
    };
  }),
}));

// The run boundary. Captures the StartRunInput so the actor threaded from the
// ingress can be inspected if execution reaches here.
vi.mock("../lib/start-run.js", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return {
    ...actual,
    startRun: vi.fn(async (input: unknown) => {
      probes.startRun.push(input);
      return { ok: true, sessionId: "sess-1" };
    }),
  };
});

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
  Prisma: { JsonNull: Symbol("JsonNull") },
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

import { createHash } from "node:crypto";
import { exportSPKI, generateKeyPair, SignJWT, type CryptoKey } from "jose";

import { isVerifiedActor } from "../lib/run-actor.js";
import { webhookRouter } from "./webhook.js";

let baseUrl: string;
let server: ReturnType<typeof express>;
let eventSigner: CryptoKey;
let jtiSeq = 0;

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
  const pair = await generateKeyPair("ES256", { extractable: true });
  eventSigner = pair.privateKey;
  keys.spaces = { "spaces-1": await exportSPKI(pair.publicKey) };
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

describe("Spaces webhooks: only the signed agent route remains", () => {
  const post = (path: string, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ task: "run the thing" }),
    });

  it("the old app-webhook routes are gone, even with a valid s2s key or a signature", async () => {
    expect((await post("/webhook/app/app-1", { "x-s2s-key": S2S_KEY })).status).toBe(404);
    expect((await post("/webhook/app/app-1", { "x-s2s-key": S2S_KEY, "x-xyne-signature": "deadbeef" })).status).toBe(404);
    expect((await post("/webhook/legacy-agent", { "x-s2s-key": S2S_KEY })).status).toBe(404);
    expect((await post("/webhook/legacy-agent")).status).toBe(404);
  });

  it("the agent route rejects a caller without a Spaces event token, s2s key or not", async () => {
    for (const headers of [{ "x-s2s-key": S2S_KEY }, {}, { "x-spaces-event": "not-a-token" }]) {
      const res = await post("/webhook/agent/p1", headers);
      expect(res.status).toBe(401);
      expect(((await res.json()) as { error?: string }).error).toBe("invalid event token");
    }
  });
});

/**
 * The signed PURPOSE is what the mention ingress acts on.
 *
 * Spaces puts `prp: "event:<eventType>"` inside the ES256-signed payload of
 * every event token (apps/backend/src/claw/events.ts:61) and has done since the
 * minter was written, so the purpose is both present and tamper-proof. These
 * drive the REAL route with REAL tokens signed by a key generated here, and
 * distinguish the route's three answers by what each one reaches:
 *
 *   refused  401, and handleWebhook is never entered
 *   ignored  200, no agent resolution, but the token is still exchanged
 *   run      200, agent resolved, handleWebhook entered
 */
describe("the mention ingress acts on the signed purpose", () => {
  // A fresh conversation per delivery: the dispatcher holds a per-conversation
  // slot for the duration of a run, so reusing one would queue the next
  // delivery instead of dispatching it.
  let convSeq = 0;
  const bodyFor = (eventType: string) =>
    Buffer.from(
      JSON.stringify({
        eventType,
        payload: {
          userId: "spaces-u1",
          workspaceId: "ws-1",
          channelId: "c-1",
          conversationId: `conv-${++convSeq}`,
          cleanContent: "hello there",
          messageId: `m-${convSeq}`,
        },
      }),
      "utf8",
    );

  async function token(
    bodyBytes: Buffer,
    opts: { prp?: string | undefined; omitPrp?: boolean; jti?: string; bh?: string } = {},
  ): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const claims: Record<string, unknown> = {
      ws: "ws-1",
      pid: "p-1",
      bh: opts.bh ?? createHash("sha256").update(bodyBytes).digest("hex"),
    };
    if (!opts.omitPrp) claims["prp"] = opts.prp;
    return new SignJWT(claims)
      .setProtectedHeader({ alg: "ES256", kid: "spaces-1", typ: "claw-event+jwt" })
      .setIssuer("xyne-spaces")
      .setAudience("xyne-claw-auth")
      .setSubject("spaces-u1")
      .setIssuedAt(now)
      .setExpirationTime(now + 300)
      .setJti(opts.jti ?? `jti-${++jtiSeq}`)
      .sign(eventSigner);
  }

  /** POST an event, returning the status, body and what the request reached. */
  async function deliver(
    eventType: string,
    opts: Parameters<typeof token>[1] = {},
  ): Promise<{ status: number; body: { success?: boolean; error?: string }; reached: { resolvedAgent: number; primed: number; startRun: number } }> {
    probes.resolvedAgent.length = 0;
    probes.primed.length = 0;
    probes.startRun.length = 0;
    const bytes = bodyFor(eventType);
    const prp = "prp" in opts || opts.omitPrp ? opts.prp : `event:${eventType}`;
    const res = await fetch(`${baseUrl}/webhook/agent/p-1`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-spaces-event": await token(bytes, { ...opts, prp }) },
      body: bytes,
    });
    const body = (await res.json()) as { success?: boolean; error?: string };
    // handleWebhook acknowledges BEFORE dispatching, so the interesting work
    // happens after the response. Wait for the probes to go quiet rather than
    // guessing a sleep: two unchanged ticks, or 2s, whichever comes first.
    const count = () => probes.resolvedAgent.length + probes.primed.length + probes.startRun.length;
    for (let quiet = 0, waited = 0; quiet < 2 && waited < 2000; waited += 25) {
      const before = count();
      await new Promise((r) => setTimeout(r, 25));
      quiet = count() === before ? quiet + 1 : 0;
    }
    return {
      status: res.status,
      body,
      reached: {
        resolvedAgent: probes.resolvedAgent.length,
        primed: probes.primed.length,
        startRun: probes.startRun.length,
      },
    };
  }

  it.each(["APP_MENTIONED", "DIRECT_MESSAGE"])(
    "runs %s, and the run carries the actor the ingress sealed",
    async (eventType) => {
      const r = await deliver(eventType);
      expect(r.status).toBe(200);
      expect(r.body.success).toBe(true);
      expect(r.reached.resolvedAgent).toBe(1);
      expect(r.reached.primed).toBe(1);

      // The whole point: the run boundary received a SEALED actor. isVerifiedActor
      // is identity-based, so no fixture or stub in this file could satisfy it —
      // only the object the real resolver sealed from the real signed token.
      expect(r.reached.startRun).toBe(1);
      const input = probes.startRun[0] as { actor?: unknown; isInternalRun?: boolean };
      expect(isVerifiedActor(input.actor)).toBe(true);
      expect(input.actor).toMatchObject({
        kind: "spacesMention",
        userId: "u-1",
        orgId: "org-1",
        agentSlug: "helper",
      });
      // Unchanged from before this commit.
      expect(input.isInternalRun).toBe(true);
      // Never sent on this path: it would 403 every retargeted USER_MENTIONED
      // against the body userId pin in start-run.ts.
      expect(input).not.toHaveProperty("authenticatedUserId");
    },
  );

  it("starts no run, and seals no actor, when the purpose is only ignorable", async () => {
    const r = await deliver("EMAIL");
    expect(r.status).toBe(200);
    expect(r.reached.startRun).toBe(0);
  });

  it("refuses a token with no purpose at all", async () => {
    const r = await deliver("APP_MENTIONED", { omitPrp: true });
    expect(r.status).toBe(401);
    expect(r.body.error).toBe("invalid event token");
    expect(r.reached.resolvedAgent).toBe(0);
    expect(r.reached.primed).toBe(0);
  });

  it("refuses an empty purpose", async () => {
    const r = await deliver("APP_MENTIONED", { prp: "" });
    expect(r.status).toBe(401);
    expect(r.reached.resolvedAgent).toBe(0);
  });

  it("refuses a flow-action token — that surface has its own route", async () => {
    const r = await deliver("APP_MENTIONED", { prp: "event:flow_action" });
    expect(r.status).toBe(401);
    expect(r.body.error).toBe("invalid event token");
    expect(r.reached.resolvedAgent).toBe(0);
    expect(r.reached.primed).toBe(0);
  });

  it.each(["EMAIL", "DESK_REPLY", "CALL_SUMMARY_READY", "A_TYPE_CLAW_HAS_NEVER_HEARD_OF"])(
    "ignores %s: 200, nothing started, token still exchanged",
    async (eventType) => {
      const r = await deliver(eventType);
      expect(r.status).toBe(200);
      expect(r.body.success).toBe(true);
      expect(r.reached.resolvedAgent).toBe(0);
      expect(r.reached.startRun).toBe(0);
      expect(r.reached.primed).toBe(1);
    },
  );

  it("refuses when the signed purpose disagrees with the signed eventType", async () => {
    const r = await deliver("APP_MENTIONED", { prp: "event:DIRECT_MESSAGE" });
    expect(r.status).toBe(401);
    expect(r.reached.resolvedAgent).toBe(0);
  });

  it("refuses a replayed event, and does not re-enter the handler", async () => {
    const jti = "jti-replay-fixed";
    const first = await deliver("APP_MENTIONED", { jti });
    expect(first.status).toBe(200);
    const second = await deliver("APP_MENTIONED", { jti });
    expect(second.status).toBe(401);
    expect(second.body.error).toBe("event replayed");
    expect(second.reached.resolvedAgent).toBe(0);
  });

  it("refuses when the body does not match the hash the token signed", async () => {
    const r = await deliver("APP_MENTIONED", { bh: createHash("sha256").update("other bytes").digest("hex") });
    expect(r.status).toBe(401);
    expect(r.reached.resolvedAgent).toBe(0);
  });
});
