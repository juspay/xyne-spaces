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
/** The agent the principal resolves to. "digital-twin" unlocks the USER_MENTIONED
 *  fan-out (webhook.ts:985 refuses USER_MENTIONED for any other slug). */
const agentState = vi.hoisted(() => ({ slug: "helper" }));
/** Spaces identity -> canonical Claw user, as users-jit would resolve it. */
const identities = vi.hoisted(() => ({
  map: {
    "spaces-u1": "u-1",
    "spaces-twin-a": "u-twin-a",
    "spaces-twin-b": "u-twin-b",
  } as Record<string, string>,
}));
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
        slug: agentState.slug,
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
      findById: vi.fn(async (id: string) => ({
      id,
      email: `${id}@example.invalid`,
      // Twin eligibility (webhook.ts:1902). The sender is twin-enabled too, so a
      // self-mention is dispatchable — which is what lets one request prove both
      // halves of the target-equality rule.
      digitalTwinEnabled: true,
      digitalTwinRespondPolicy: "always",
    })),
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
  resolveClawUserIdForSpacesIdentity: vi.fn(async (id: string) => identities.map[id]),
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

// Twin eligibility: the twin agent must be allowed to act for each MENTIONED
// user in Spaces (webhook.ts:1909). Real network; stubbed to "allowed".
vi.mock("../surfaces/spaces/user-auth.js", () => ({
  resolveAgentSpacesAuth: vi.fn(async () => ({ agentToken: "at", workspaceId: "ws-1" })),
  resolveUserSpacesAuth: vi.fn(async () => null),
  clawAgentIdForSlug: vi.fn(async () => "agent-1"),
}));

vi.mock("../services/twinMentionIntake.js", () => ({
  twinGateAllowsDispatch: vi.fn(async () => true),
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

/** One real event token, signed by the key generated in beforeAll. */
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
      const input = probes.startRun[0] as {
        actor?: unknown;
        isInternalRun?: boolean;
        authenticatedUserId?: unknown;
        body?: Record<string, unknown>;
      };
      expect(isVerifiedActor(input.actor)).toBe(true);
      expect(input.actor).toMatchObject({
        kind: "spacesMention",
        userId: "u-1",
        orgId: "org-1",
        agentSlug: "helper",
      });
      // Unchanged from before this commit.
      expect(input.isInternalRun).toBe(true);
      // Identity now travels as an argument, because the sender path goes
      // through the shared boundary. The body-userId pin in start-run.ts cannot
      // fire here: the boundary strips userId from the body, so there is no body
      // value to disagree with.
      expect(input.authenticatedUserId).toBe("u-1");
      expect((input as { body?: Record<string, unknown> }).body).not.toHaveProperty("userId");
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

/**
 * USER_MENTIONED fans out one run per mentioned user, and the sealed actor
 * describes the SENDER. So the actor belongs to exactly the dispatch whose
 * target is its own user, and to no other.
 *
 * One request proves both halves: the sender mentions themself AND someone
 * else, so the same fan-out produces one run that may carry the actor and one
 * that must not. Driven through the real route with a real signed token; the
 * twin eligibility checks (registered, twin-enabled, agent may act for them)
 * all run for real against the stubbed data layer.
 */
describe("USER_MENTIONED: the actor rides only its own target's run", () => {
  // A fresh conversation per request: the dispatcher holds a per-conversation
  // slot for a run's duration, so reusing one would queue the next request
  // instead of fanning it out.
  let twinSeq = 0;
  const twinBody = (mentionedUserIds: string[]) => {
    const n = ++twinSeq;
    return Buffer.from(
      JSON.stringify({
        eventType: "USER_MENTIONED",
        payload: {
          userId: "spaces-u1",
          workspaceId: "ws-1",
          channelId: "c-1",
          conversationId: `conv-twin-${n}`,
          cleanContent: "hey @you",
          messageId: `m-twin-${n}`,
          mentionedUserIds,
        },
      }),
      "utf8",
    );
  };

  /** POST a USER_MENTIONED event and return every run it started. */
  async function fanOut(mentionedUserIds: string[]): Promise<Array<{ userId: unknown; actor: unknown; isInternalRun: unknown }>> {
    probes.startRun.length = 0;
    const bytes = twinBody(mentionedUserIds);
    const res = await fetch(`${baseUrl}/webhook/agent/p-1`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-spaces-event": await token(bytes, { prp: "event:USER_MENTIONED" }) },
      body: bytes,
    });
    expect(res.status).toBe(200);
    const count = () => probes.startRun.length;
    for (let quiet = 0, waited = 0; quiet < 3 && waited < 3000; waited += 25) {
      const before = count();
      await new Promise((r) => setTimeout(r, 25));
      quiet = count() === before ? quiet + 1 : 0;
    }
    return probes.startRun.map((i) => {
      const input = i as { body?: { userId?: unknown }; actor?: unknown; isInternalRun?: unknown };
      return { userId: input.body?.userId, actor: input.actor, isInternalRun: input.isInternalRun };
    });
  }

  beforeAll(() => {
    // webhook.ts:985 drops USER_MENTIONED for any agent but the twin.
    agentState.slug = "digital-twin";
  });
  afterAll(() => {
    agentState.slug = "helper";
  });

  it("gives the actor to the sender's own twin run and to no other", async () => {
    const runs = await fanOut(["spaces-u1", "spaces-twin-b"]);
    expect(runs.map((r) => r.userId)).toEqual(["u-1", "u-twin-b"]);

    const mine = runs.find((r) => r.userId === "u-1");
    const theirs = runs.find((r) => r.userId === "u-twin-b");

    // The sender IS the actor's user, so this run is the one it describes.
    expect(isVerifiedActor(mine?.actor)).toBe(true);
    expect(mine?.actor).toMatchObject({ kind: "spacesMention", userId: "u-1" });

    // A different user's run gets nothing — not a different actor, nothing.
    expect(theirs?.actor).toBeUndefined();
  });

  it("gives no actor to any run when the sender mentioned only other people", async () => {
    const runs = await fanOut(["spaces-twin-a", "spaces-twin-b"]);
    expect(runs.map((r) => r.userId)).toEqual(["u-twin-a", "u-twin-b"]);
    for (const run of runs) expect(run.actor).toBeUndefined();
  });

  it("still fans out one run per mentioned user, shaped as before", async () => {
    const runs = await fanOut(["spaces-twin-a", "spaces-twin-b"]);
    expect(runs).toHaveLength(2);
    // Unchanged from before the actor work: each run is internal and carries its
    // own target as the body user.
    for (const run of runs) expect(run.isInternalRun).toBe(true);
    expect(new Set(runs.map((r) => r.userId))).toEqual(new Set(["u-twin-a", "u-twin-b"]));
  });

  it("skips a mentioned user who has no Claw identity, without dropping the rest", async () => {
    const runs = await fanOut(["spaces-twin-a", "spaces-nobody"]);
    expect(runs.map((r) => r.userId)).toEqual(["u-twin-a"]);
    expect(runs[0]?.actor).toBeUndefined();
  });
});

/**
 * The sender path now goes through the shared Spaces boundary; the twin path
 * does not. Both are observable at the run boundary without asking which
 * function was called:
 *
 *   via dispatchSpacesRun  identity is an ARGUMENT — authenticatedUserId and
 *                          headerOrgId are set and the body carries neither
 *   via startRun (twin)    identity is still in the BODY, as before
 */
describe("site 1: the sender path goes through the shared boundary", () => {
  const body = (eventType: string, extra: Record<string, unknown> = {}) =>
    Buffer.from(
      JSON.stringify({
        eventType,
        payload: {
          userId: "spaces-u1",
          workspaceId: "ws-1",
          channelId: "c-1",
          conversationId: `conv-b-${eventType}-${JSON.stringify(extra).length}`,
          cleanContent: "hello there",
          messageId: `m-b-${eventType}`,
          ...extra,
        },
      }),
      "utf8",
    );

  async function send(eventType: string, extra: Record<string, unknown> = {}) {
    probes.startRun.length = 0;
    const bytes = body(eventType, extra);
    const res = await fetch(`${baseUrl}/webhook/agent/p-1`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-spaces-event": await token(bytes, { prp: `event:${eventType}` }) },
      body: bytes,
    });
    expect(res.status).toBe(200);
    for (let quiet = 0, waited = 0; quiet < 3 && waited < 3000; waited += 25) {
      const before = probes.startRun.length;
      await new Promise((r) => setTimeout(r, 25));
      quiet = probes.startRun.length === before ? quiet + 1 : 0;
    }
    return probes.startRun as Array<{
      body?: Record<string, unknown>;
      authenticatedUserId?: unknown;
      headerOrgId?: unknown;
      browser?: { deviceSignature?: unknown };
      actor?: unknown;
      isInternalRun?: unknown;
    }>;
  }

  it("sends identity as an argument and strips it from the body", async () => {
    const runs = await send("APP_MENTIONED");
    expect(runs).toHaveLength(1);
    const input = runs[0]!;
    expect(input.authenticatedUserId).toBe("u-1");
    expect(input.headerOrgId).toBe("org-1");
    expect(input.body).not.toHaveProperty("userId");
    expect(input.body).not.toHaveProperty("orgId");
    // The run still carries the sealed actor, and is still internal.
    expect(isVerifiedActor(input.actor)).toBe(true);
    expect(input.isInternalRun).toBe(true);
  });

  it("keeps the mention capability checks: the task and eventType survive", async () => {
    const input = (await send("DIRECT_MESSAGE"))[0]!;
    // eventType is a gated field spacesMention IS granted, with this value.
    expect(input.body?.["eventType"]).toBe("DIRECT_MESSAGE");
    expect(input.body?.["task"]).toBeTruthy();
  });

  it("forwards the sender's device approval", async () => {
    const input = (await send("APP_MENTIONED", { clawRunApproval: "aaa.bbb.ccc" }))[0]!;
    expect(input.browser?.deviceSignature).toBe("aaa.bbb.ccc");
  });

  // GAP: the org half of the eligibility gate has no behavioural control. Making
  // the two agent-row reads disagree breaks the dispatch for unrelated reasons
  // (no run starts at all), so the fallback it guards cannot be observed here.
  // It stays as fail-safe code: a divergence keeps today's path rather than
  // failing a mention.
  it("leaves the twin path on its old shape, with identity in the body", async () => {
    agentState.slug = "digital-twin";
    try {
      const runs = await send("USER_MENTIONED", { mentionedUserIds: ["spaces-twin-b"] });
      expect(runs).toHaveLength(1);
      const input = runs[0]!;
      // Unmigrated: the body still names its user, and no identity argument.
      expect(input.body?.["userId"]).toBe("u-twin-b");
      expect(input.authenticatedUserId).toBeUndefined();
      expect(input.actor).toBeUndefined();
    } finally {
      agentState.slug = "helper";
    }
  });

  it("never lets a twin run inherit the sender's approval", async () => {
    agentState.slug = "digital-twin";
    try {
      const input = (
        await send("USER_MENTIONED", { mentionedUserIds: ["spaces-twin-b"], clawRunApproval: "aaa.bbb.ccc" })
      )[0]!;
      expect(input.browser).toBeUndefined();
    } finally {
      agentState.slug = "helper";
    }
  });
});
