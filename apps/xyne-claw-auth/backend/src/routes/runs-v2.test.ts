import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";

/**
 * POST /claw/api/v2/runs — the credential-bearing door.
 *
 * Boots the REAL router over the REAL boundary (lib/run-boundary.ts) and the
 * REAL actor model (lib/run-actor.ts). Only the edges are stubbed: the run
 * layer's `startRun`, and the auth module's accessor for the verified user.
 *
 * `verifiedUser` is stubbed rather than the whole credential flow because the
 * route's contract is "identity comes from that accessor and from nowhere
 * else" — so what matters here is that a request with no verified user starts
 * nothing, and that a request with one cannot have its identity changed by its
 * body. The credential verification itself is require-auth.ts's own test.
 */

const probes = vi.hoisted(() => ({
  /** What reached the run layer. */
  startRun: [] as Array<Record<string, unknown>>,
}));

const state = vi.hoisted(() => ({
  /** The credential-verified user, or undefined for an unauthenticated call. */
  who: { userId: "u-1", orgId: "org-1", via: "session" } as
    | { userId: string; orgId?: string; via: string }
    | undefined,
  /** Set => the run layer refuses. */
  refusal: null as null | Record<string, unknown>,
}));

vi.mock("../config.js", () => ({
  CONFIG: {
    internalUrl: "http://claw.invalid",
    selfUrl: "https://auth.example.invalid",
    xyneClawUrl: "http://claw.local",
    spacesAppUrl: "https://spaces.invalid",
    encryptionKey: "test-encryption-key-32-bytes-aaaaaa",
    xyneClawS2sKey: "k",
    spacesDelegationPublicKeys: {},
  },
}));

vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
  createTraceId: () => "trace-1",
}));

vi.mock("../middleware/require-auth.js", () => ({
  requireAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireUserAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireClawAdmin: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireResultToken: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  verifiedUser: vi.fn(() => state.who),
}));

vi.mock("../lib/start-run.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  startRun: vi.fn(async (input: Record<string, unknown>) => {
    probes.startRun.push(input);
    if (state.refusal) return state.refusal;
    return { ok: true, sessionId: `sess-${probes.startRun.length}` };
  }),
}));

vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("@prisma/client", () => ({ Prisma: { JsonNull: Symbol("JsonNull") }, PrismaClient: class {} }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => new Proxy({}, { get: () => async () => null }) } }));
vi.mock("../repositories/index.js", () => new Proxy({}, { get: () => new Proxy({}, { get: () => vi.fn(async () => null) }), has: () => true }));
vi.mock("../lib/users-jit.js", () => ({
  resolveClawUserIdForSpacesIdentity: vi.fn(async (id: string) => id),
  spacesUserIdForClawUser: vi.fn(async () => "spaces-u1"),
  ensureUserExists: vi.fn(async () => null),
  getWorkspaceIdForUser: vi.fn(async () => "ws-1"),
}));
vi.mock("../surfaces/messaging/plugin.js", () => ({ MESSAGING_CHANNEL_KEYS: ["whatsapp", "whatsapp-cloud"] }));

const { runsV2Router } = await import("./runs-v2.js");
const { capabilitiesForKind } = await import("../lib/run-actor.js");

let baseUrl: string;
let server: ReturnType<typeof express>;

beforeAll(async () => {
  server = express();
  server.use(express.json());
  server.use("/claw/api/v2/runs", runsV2Router);
  const listener = server.listen(0);
  await new Promise<void>((resolve) => listener.on("listening", resolve));
  const address = listener.address();
  baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  (server as unknown as { _l: unknown })._l = listener;
});

afterAll(async () => {
  const l = (server as unknown as { _l?: { close: (cb: () => void) => void } })._l;
  if (l) await new Promise<void>((resolve) => l.close(() => resolve()));
});

beforeEach(() => {
  probes.startRun.length = 0;
  state.who = { userId: "u-1", orgId: "org-1", via: "session" };
  state.refusal = null;
});

async function post(body: unknown) {
  const res = await fetch(`${baseUrl}/claw/api/v2/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const RUN = { task: "do the thing", agentSlug: "helper" };

describe("it starts a run for the credential's user, and nobody else", () => {
  it("dispatches with the verified user as the subject", async () => {
    const { status, body } = await post(RUN);
    expect(status).toBe(200);
    expect(body["sessionId"]).toBeTruthy();
    expect(probes.startRun).toHaveLength(1);
    expect(probes.startRun[0]).toMatchObject({ authenticatedUserId: "u-1", headerOrgId: "org-1" });
  });

  it("carries a sealed user actor", async () => {
    await post(RUN);
    expect(probes.startRun[0]!["actor"]).toMatchObject({ kind: "user", userId: "u-1", orgId: "org-1" });
  });

  it("is NOT an internal run — a credential does not shape the run", async () => {
    // isInternalRun comes from the actor's runShaping grant. The surfaces are
    // internal callers; a person with a cookie is not.
    await post(RUN);
    expect(probes.startRun[0]!["isInternalRun"]).toBe(false);
  });

  it("forwards the accepted fields unchanged", async () => {
    await post({ ...RUN, conversationId: "conv-1", context: "ctx", fastMode: true, idempotencyKey: "k-1" });
    expect(probes.startRun[0]!["body"]).toMatchObject({
      task: "do the thing",
      agentSlug: "helper",
      conversationId: "conv-1",
      context: "ctx",
      fastMode: true,
      idempotencyKey: "k-1",
    });
  });

  it("passes a run-layer refusal straight back", async () => {
    state.refusal = { ok: false, status: 404, error: "Agent 'helper' not found" };
    const { status, body } = await post(RUN);
    expect(status).toBe(404);
    expect(body["error"]).toContain("not found");
  });
});

describe("without a credential it starts nothing", () => {
  it("401s when the request names no verified user", async () => {
    state.who = undefined;
    const { status, body } = await post(RUN);
    expect(status).toBe(401);
    expect(String(body["error"])).toContain("no authenticated user");
    expect(probes.startRun).toHaveLength(0);
  });

  it("403s when the verified user has no org, rather than running org-less", async () => {
    state.who = { userId: "u-1", via: "session" };
    const { status } = await post(RUN);
    expect(status).toBe(403);
    expect(probes.startRun).toHaveLength(0);
  });

  it("refuses an unauthenticated call before looking at its body", async () => {
    // Order matters: a malformed body from an unauthenticated caller must not
    // be distinguishable from a well-formed one.
    state.who = undefined;
    const { status, body } = await post({ nonsense: 1, __skipUserMessagePersist: true });
    expect(status).toBe(401);
    expect(String(body["error"])).toContain("no authenticated user");
    expect(probes.startRun).toHaveLength(0);
  });
});

describe("identity in the body changes nothing and is refused", () => {
  it.each(["userId", "orgId", "workspaceId", "userName", "userEmail", "spacesUserId", "senderId"])(
    "refuses a body carrying %s",
    async (field) => {
      const { status, body } = await post({ ...RUN, [field]: "impostor" });
      expect(status).toBe(400);
      expect(String(body["error"]).toLowerCase()).toContain("identity");
      expect(probes.startRun).toHaveLength(0);
    },
  );

  it("never lets a body-supplied user reach the run layer", async () => {
    await post({ ...RUN, userId: "u-IMPOSTOR" });
    expect(JSON.stringify(probes.startRun)).not.toContain("u-IMPOSTOR");
  });
});

describe("a credential grants no power to shape the run", () => {
  it.each([
    "providerConfigs",
    "agentConfig",
    "eventType",
    "triggerSource",
    "callbackUrl",
    "progressUrl",
    "awakening",
    "skills",
    "recordingRefs",
    "slackDelivery",
    "channelDelivery",
    "sessionToken",
  ])("refuses %s", async (field) => {
    const { status, body } = await post({ ...RUN, [field]: "x" });
    expect(status).toBe(400);
    expect(String(body["error"])).toContain(field);
    expect(probes.startRun).toHaveLength(0);
  });

  it("the user grant is empty, which is what makes the above hold", () => {
    const caps = capabilitiesForKind("user");
    expect(caps.privilegedFields).toHaveLength(0);
    expect(caps.eventTypes).toHaveLength(0);
    expect(caps.triggerSources).toHaveLength(0);
    expect(caps.runShaping).toBe(false);
    expect(caps.bodyTrust).toBe(false);
    expect(caps.skipOwnershipBackstop).toBe(false);
  });
});

describe("the body is an allowlist, not a pass-through", () => {
  it("refuses an unknown field instead of ignoring it", async () => {
    const { status, body } = await post({ ...RUN, speling: "mistake" });
    expect(status).toBe(400);
    expect(String(body["error"])).toContain("speling");
    expect(probes.startRun).toHaveLength(0);
  });

  it("names every unknown field, so one fix is enough", async () => {
    const { body } = await post({ ...RUN, alpha: 1, omega: 2 });
    expect(String(body["error"])).toContain("alpha");
    expect(String(body["error"])).toContain("omega");
  });

  it.each(["__skipUserMessagePersist", "__internal", "__proto__hack"])(
    "refuses the internal flag %s",
    async (field) => {
      const { status, body } = await post({ ...RUN, [field]: true });
      expect(status).toBe(400);
      expect(String(body["error"])).toContain("internal to the run layer");
      expect(probes.startRun).toHaveLength(0);
    },
  );

  it("reports an internal flag as internal, not merely unknown", async () => {
    const { body } = await post({ ...RUN, __skipUserMessagePersist: true, alsoUnknown: 1 });
    expect(String(body["error"])).toContain("internal to the run layer");
    expect(String(body["error"])).not.toContain("alsoUnknown");
  });

  it("accepts an empty body's worth of optional fields", async () => {
    // The run layer decides what is REQUIRED; this door only decides what is
    // permitted, so a body with none of the optional fields still reaches it.
    const { status } = await post({ task: "t" });
    expect(status).toBe(200);
    expect(probes.startRun).toHaveLength(1);
  });
});
