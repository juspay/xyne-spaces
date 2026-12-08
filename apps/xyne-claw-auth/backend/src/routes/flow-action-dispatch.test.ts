import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import { createHash } from "node:crypto";
import { exportSPKI, generateKeyPair, SignJWT, type CryptoKey } from "jose";

/**
 * A route harness for the signed flow-click surface.
 *
 * POST /flow/agent/:principalId/action is the only way a card click reaches a
 * run, and until now the whole 2,900-line module was tested by reading its
 * source. This boots the REAL agentFlowActionRouter with the REAL
 * verifyAgentFlowClick middleware and drives it with REAL ES256-signed click
 * tokens, so the layered checks on the way to a dispatch are exercised rather
 * than described.
 *
 * The `user-answer` action is the path driven here. It carries three
 * independent proofs that the clicker is the card's subject, and a click has to
 * pass all of them before any run starts:
 *
 *   1. verifyAgentFlowClick  the envelope's context.userId must be the token's sub
 *   2. matchesCallerUserId   the card's baked subject must be the clicker
 *   3. questionSet.userId    the SERVER-side question record must agree too
 *
 * Only the data layer and the outbound edges are stubbed. The middleware, the
 * HMAC gate, the ownership ladder and the dispatch decision all run for real.
 */

const probes = vi.hoisted(() => ({
  /** The unmigrated boundary: identity rides in `who`/body. */
  runFor: [] as Array<{ body: Record<string, unknown>; who: Record<string, unknown> }>,
  /** The shared boundary: dispatchSpacesRun ends up here with identity as args. */
  startRun: [] as Array<Record<string, unknown>>,
  /** What persistGoalStart stored — the ActiveGoal payload a refire replays. */
  persistedGoals: [] as Array<Record<string, unknown>>,
  /** registerRunRecovery calls — recorded, not swallowed, so run durability is asserted. */
  recovery: [] as Array<Record<string, unknown>>,
}));
const state = vi.hoisted(() => ({
  /** The server-side question record `getQuestion` returns. */
  question: null as null | Record<string, unknown>,
  /** Whether the card's HMAC verifies. */
  signatureOk: true,
  /** Non-empty => workspace-scoped resolution returns a different user. */
  scopedSuffix: "",
  /** Non-empty => the subject's org differs from the actor's. */
  subjectOrg: "",
  /** Set => the run layer refuses, to prove a boundary refusal is terminal. */
  startRunRefusal: null as null | Record<string, unknown>,
  /** The outstanding plan card `getActivePlanCard` returns. */
  activePlan: null as null | Record<string, unknown>,
  /** The conversation session, whose senderId owns the plan. */
  priorCtx: null as null | Record<string, unknown>,
  keys: {} as Record<string, string>,
}));

vi.mock("../config.js", () => ({
  CONFIG: {
    internalUrl: "http://claw.invalid",
    selfUrl: "https://auth.example.invalid",
    xyneClawUrl: "http://claw.local",
    spacesAppUrl: "https://spaces.invalid",
    encryptionKey: "test-encryption-key-32-bytes-aaaaaa",
    xyneClawS2sKey: "k",
    runRecoveryMaxRetries: 1,
    runRecoveryTimeoutMs: 1000,
    runRecoveryBackoffMs: 10,
    get spacesDelegationPublicKeys() {
      return state.keys;
    },
  },
}));

vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
  createTraceId: () => "trace-1",
}));

vi.mock("../db.js", () => ({
  prisma: {
    agent: {
      findUnique: vi.fn(async () => ({ id: "agent-1", slug: "helper", name: "Helper", orgId: "org-1", spacesAppId: null, isDefault: false, config: null })),
      // findUnique (by id) is the ACTOR's agent; findFirst (by slug) is the
      // SUBJECT's. Diverging only the latter is how the org fallback is tested.
      findFirst: vi.fn(async () => ({ id: "agent-1", slug: "helper", name: "Helper", orgId: state.subjectOrg || "org-1", spacesAppId: null, isDefault: false, config: null })),
      findMany: vi.fn(async () => []),
    },
    user: { findUnique: vi.fn(async () => ({ orgId: state.subjectOrg || "org-1" })) },
  },
}));

vi.mock("../repositories/index.js", () => {
  const empty = new Proxy({}, { get: () => vi.fn(async () => null) });
  return new Proxy({}, { get: () => empty, has: () => true });
});

vi.mock("../crypto.js", () => ({ decrypt: vi.fn(() => "s"), encrypt: vi.fn(() => "a:b:c") }));

vi.mock("../redis.js", () => {
  const store = new Map<string, string>();
  const known: Record<string, unknown> = {
    set: async (...a: unknown[]) => {
      const [k, v] = a as [string, string];
      if (a.includes("NX") && store.has(k)) return null;
      store.set(k, v);
      return "OK";
    },
    get: async (...a: unknown[]) => store.get((a as [string])[0]) ?? null,
    del: async (...a: unknown[]) => (store.delete((a as [string])[0]) ? 1 : 0),
    exists: async (...a: unknown[]) => (store.has((a as [string])[0]) ? 1 : 0),
  };
  const conn = new Proxy(known, { get: (t, k: string) => (k in t ? t[k] : async () => null), has: () => true });
  return { redisService: { getConnection: () => conn } };
});

// The clicker's Spaces id resolves to a canonical Claw user; anything else is
// unresolvable, which is how the divergence cases below are built.
vi.mock("../lib/users-jit.js", () => ({
  // Workspace-SCOPED and UNSCOPED resolution are separate lookups in
  // lib/users-jit.ts, and for a user with identities in several workspaces they
  // can disagree. `state.scopedSuffix` reproduces that: an actor's user resolves
  // scoped, a card's baked id resolves unscoped.
  resolveClawUserIdForSpacesIdentity: vi.fn(async (id: string, ws?: string | null) => {
    const base = ({ "spaces-clicker": "u-clicker", "u-clicker": "u-clicker", "spaces-other": "u-other" } as Record<string, string>)[id];
    if (!base) return undefined;
    return ws && state.scopedSuffix ? `${base}${state.scopedSuffix}` : base;
  }),
  spacesUserIdForClawUser: vi.fn(async () => "spaces-clicker"),
  ensureUserExists: vi.fn(async () => null),
  getWorkspaceIdForUser: vi.fn(async () => "ws-1"),
}));

// The run boundary. Captures instead of running.
vi.mock("../lib/run-control.js", () => ({
  runFor: vi.fn(async (body: Record<string, unknown>, who: Record<string, unknown>) => {
    probes.runFor.push({ body, who });
    return { ok: true, sessionId: `sess-${probes.runFor.length}` };
  }),
  cancelRun: vi.fn(async () => ({ ok: true })),
}));

vi.mock("../lib/start-run.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  startRun: vi.fn(async (input: Record<string, unknown>) => {
    // Recorded BEFORE the refusal check, so "it reached the boundary and was
    // refused" is distinguishable from "it never reached the boundary".
    probes.startRun.push(input);
    if (state.startRunRefusal) return state.startRunRefusal;
    return { ok: true, sessionId: `sess-b${probes.startRun.length}` };
  }),
}));

// Plan-approval server state: the outstanding card and its todos live here, and
// the plan's owner comes from the conversation session (or a binding), never
// from the submitted flow JSON.
vi.mock("../lib/session-context.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  getActivePlanCard: vi.fn(async () => state.activePlan),
  clearActivePlanCard: vi.fn(async () => undefined),
  setPlanExecMeta: vi.fn(async () => undefined),
  clearPlanExecMeta: vi.fn(async () => undefined),
  normalizePlanTitle: vi.fn((t: string) => t),
}));

vi.mock("../lib/agent-widget-binding.js", () => ({
  findPlanBindingByMessageId: vi.fn(async () => null),
  readPlanBindingData: vi.fn(() => null),
  consumePlanBinding: vi.fn(async () => true),
}));

// The goal relooper: `start-goal` normalises its condition here, asks for the
// first turn's task, and persists the ActiveGoal the refire later replays.
vi.mock("../services/goalRelooper.js", () => ({
  normalizeGoalCondition: vi.fn((c: unknown) => String(c ?? "")),
  handleSlashCommandBeforeRun: vi.fn(async () => ({
    kind: "goalStarted",
    firstTurnTask: "work towards the goal",
    condition: "until done",
  })),
  persistGoalStart: vi.fn(async (args: Record<string, unknown>) => {
    probes.persistedGoals.push(args);
  }),
}));

// The card HMAC and the server-side question record: both reached by dynamic
// import inside the handler, so both are mockable here.
vi.mock("./mcp.js", () => ({
  verifyActionSignature: vi.fn(() => state.signatureOk),
  verifyActionSignatureAny: vi.fn(() => state.signatureOk),
  writeActionPayload: vi.fn(() => ({})),
}));

// Background run-durability bookkeeping the agent-call tail awaits. It is a
// queue-backed worker module, not part of the authorization path under test,
// and left real it never settles here.
vi.mock("../queue/run-recovery-worker.js", () => ({
  registerRunRecovery: vi.fn(async (params: Record<string, unknown>) => {
    probes.recovery.push(params);
  }),
  runRecoveryWorker: null,
}));

vi.mock("./pending-questions.js", () => ({
  getQuestion: vi.fn(async () => state.question),
  consumeQuestion: vi.fn(async () => state.question),
  pendingQuestionsRouter: express.Router(),
}));

vi.mock("./webhook.js", () => ({
  setSession: vi.fn(async () => undefined),
  getSession: vi.fn(async () => null),
  getSessionByConv: vi.fn(async () => state.priorCtx),
  drainNextQueued: vi.fn(async () => undefined),
  reconcileStoppedRuns: vi.fn(async () => ({})),
  handleAutomationWebhook: vi.fn(async () => undefined),
  fetchConversationHistory: vi.fn(async () => undefined),
  threadAwarenessContext: vi.fn(() => ""),
  webhookRouter: express.Router(),
}));

// The principal directory the click resolver cross-checks the token against.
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
  primeAgentAuthFromEvent: vi.fn(async () => null),
  getSpacesAuthForAgent: vi.fn(async () => null),
  getAgentAuth: vi.fn(async () => null),
}));

vi.mock("../lib/spaces-bot.js", () => ({
  getAgentBotAuth: vi.fn(async () => ({ botUserId: "bot-1", token: "t" })),
  botBearer: vi.fn(async () => "bearer"),
  spacesBotUrl: vi.fn(() => "https://spaces.invalid"),
}));

vi.mock("../surfaces/spaces/client.js", () => ({
  spacesAppFetchGet: vi.fn(async () => ({ ok: true, body: {} })),
  spacesAppFetchPost: vi.fn(async () => ({ ok: true, body: {} })),
}));

vi.mock("../surfaces/spaces/post-message.js", () => ({
  postAgentMessage: vi.fn(async () => ({ ok: true, messageId: "m-1" })),
  editAgentMessage: vi.fn(async () => ({ ok: true })),
}));

vi.mock("@prisma/client", () => ({
  Prisma: { JsonNull: Symbol("JsonNull") },
  PrismaClient: class MockPrismaClient {},
}));

vi.mock("../services/storageService.js", () => ({
  gcsService: {
    uploadFile: vi.fn(async () => ({})),
    getSignedUrl: vi.fn(async () => "https://storage.invalid/s"),
    downloadFile: vi.fn(async () => Buffer.alloc(0)),
    deleteFile: vi.fn(async () => undefined),
  },
}));

const { agentFlowActionRouter } = await import("./flow-action.js");

let baseUrl: string;
let server: ReturnType<typeof express>;
let signer: CryptoKey;
let jtiSeq = 0;

beforeAll(async () => {
  server = express();
  // main.ts sets req.rawBody via the json verify callback; the click token's
  // `bh` covers these exact bytes, so the harness must do the same.
  server.use(
    express.json({
      verify: (req: express.Request, _res: express.Response, buf: Buffer) => {
        (req as unknown as { rawBody?: Buffer }).rawBody = Buffer.from(buf);
      },
    }),
  );
  server.use("/flow/agent", agentFlowActionRouter);
  const listener = server.listen(0);
  await new Promise<void>((resolve) => listener.on("listening", resolve));
  const address = listener.address();
  baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  (server as unknown as { _listener: unknown })._listener = listener;

  const pair = await generateKeyPair("ES256", { extractable: true });
  signer = pair.privateKey;
  state.keys = { "spaces-1": await exportSPKI(pair.publicKey) };
});

afterAll(async () => {
  const listener = (server as unknown as { _listener?: { close: (cb: () => void) => void } })._listener;
  if (listener) await new Promise<void>((resolve) => listener.close(() => resolve()));
});

/** A real flow-click token over `bytes`, as Spaces mints one. */
async function clickToken(bytes: Buffer, opts: { sub?: string; prp?: string } = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    ws: "ws-1",
    pid: "p-1",
    prp: opts.prp ?? "event:flow_action",
    bh: createHash("sha256").update(bytes).digest("hex"),
  })
    .setProtectedHeader({ alg: "ES256", kid: "spaces-1", typ: "claw-event+jwt" })
    .setIssuer("xyne-spaces")
    .setAudience("xyne-claw-auth")
    .setSubject(opts.sub ?? "spaces-clicker")
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .setJti(`jti-${++jtiSeq}`)
    .sign(signer);
}

interface ClickOpts {
  /** The subject baked into the card. */
  cardUserId?: string;
  /** The user named in the envelope (what verifyAgentFlowClick checks). */
  envelopeUserId?: string;
  /** The Spaces user the token is signed for. */
  tokenSub?: string;
  prp?: string;
}

/** Drive one user-answer click and return the runs it started. */
async function clickUserAnswer(opts: ClickOpts = {}) {
  probes.runFor.length = 0;
  probes.startRun.length = 0;
  const n = ++jtiSeq;
  const body = {
    actionId: "submit-user-answer",
    values: { answers: { q1: "because" } },
    context: {
      flowJSON: {
        data: {
          actionType: "user-answer",
          questionId: `q-${n}`,
          agentSlug: "helper",
          spacesAppId: "app-1",
          channelId: "c-1",
          conversationId: `conv-${n}`,
          userId: opts.cardUserId ?? "u-clicker",
          signature: "card-hmac",
        },
      },
      messageId: `m-${n}`,
      conversationId: `conv-${n}`,
      userId: opts.envelopeUserId ?? "spaces-clicker",
    },
  };
  const bytes = Buffer.from(JSON.stringify(body), "utf8");
  const res = await fetch(`${baseUrl}/flow/agent/p-1/action`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-spaces-event": await clickToken(bytes, {
        ...(opts.tokenSub ? { sub: opts.tokenSub } : {}),
        ...(opts.prp ? { prp: opts.prp } : {}),
      }),
    },
    body: bytes,
  });
  // The handler answers before its dispatch tail finishes; wait for quiet.
  // Each click uses its own conversation, and runs are attributed by it. The
  // handler acks before dispatching, so a previous click's fire-and-forget tail
  // can land during the next test; filtering by conversation makes each
  // assertion see only its own run instead of whatever arrived last.
  const conv = `conv-${n}`;
  const mine = <T extends { body?: Record<string, unknown> }>(xs: T[]) =>
    xs.filter((x) => x.body?.["conversationId"] === conv);
  const count = () => mine(probes.runFor).length + mine(probes.startRun as Array<{ body?: Record<string, unknown> }>).length;
  for (let quiet = 0, waited = 0; quiet < 4 && waited < 2500; waited += 25) {
    const before = count();
    await new Promise((r) => setTimeout(r, 25));
    quiet = count() === before ? quiet + 1 : 0;
  }
  return {
    status: res.status,
    runs: mine(probes.runFor),
    viaBoundary: mine(probes.startRun as Array<{ body?: Record<string, unknown> }>) as Array<Record<string, unknown>>,
  };
}

beforeEach(() => {
  probes.runFor.length = 0;
  probes.startRun.length = 0;
  probes.persistedGoals.length = 0;
  probes.recovery.length = 0;
  state.signatureOk = true;
  state.scopedSuffix = "";
  state.subjectOrg = "";
  state.startRunRefusal = null;
  state.activePlan = null;
  state.priorCtx = null;
  // The server-side record agrees with the card by default.
  state.question = {
    questionId: "q",
    userId: "u-clicker",
    agentSlug: "helper",
    channelId: "c-1",
    conversationId: "conv",
    // UserQuestion shape: `question` + `type`, not prompt/kind.
    questions: [{ id: "q1", question: "why?", type: "open_ended", required: true }],
  };
});

describe("the signed flow-click route reaches a run", () => {
  it("dispatches a user-answer click for the card's subject", async () => {
    const { status, runs, viaBoundary } = await clickUserAnswer();
    expect(status).toBe(200);
    // Migration-invariant: one run started, for this user, by whichever
    // boundary the eligibility check selected.
    const started = [...runs, ...viaBoundary] as Array<Record<string, unknown>>;
    expect(started).toHaveLength(1);
    const named =
      (started[0]!["who"] as Record<string, unknown> | undefined)?.["userId"] ??
      started[0]!["authenticatedUserId"];
    expect(named).toBe("u-clicker");
  });

  it("carries a sealed actor, so the run is not least-privilege", async () => {
    const { runs, viaBoundary } = await clickUserAnswer();
    const { isVerifiedActor } = await import("../lib/run-actor.js");
    const actor = runs[0]?.who["actor"] ?? viaBoundary[0]?.["actor"];
    expect(isVerifiedActor(actor)).toBe(true);
  });
});

describe("site 10 goes through the shared boundary, and falls back when it cannot", () => {
  it("sends identity as an argument and strips it from the body", async () => {
    const { viaBoundary, runs } = await clickUserAnswer();
    expect(runs).toHaveLength(0);
    expect(viaBoundary).toHaveLength(1);
    const input = viaBoundary[0]! as {
      authenticatedUserId?: unknown;
      headerOrgId?: unknown;
      body?: Record<string, unknown>;
      actor?: unknown;
    };
    expect(input.authenticatedUserId).toBe("u-clicker");
    expect(input.headerOrgId).toBe("org-1");
    expect(input.body).not.toHaveProperty("userId");
    expect(input.body).not.toHaveProperty("orgId");
    const { isVerifiedActor } = await import("../lib/run-actor.js");
    expect(isVerifiedActor(input.actor)).toBe(true);
  });

  it("keeps the payload otherwise intact", async () => {
    const { viaBoundary } = await clickUserAnswer();
    const body = (viaBoundary[0] as { body: Record<string, unknown> }).body;
    expect(body["callbackUrl"]).toContain("/webhook/result");
    expect(body["progressUrl"]).toContain("/webhook/progress");
    expect(body["task"]).toContain("answered your questions");
    // Nothing was added to buy capabilities the actor does not have.
    expect(body).not.toHaveProperty("eventType");
    expect(body).not.toHaveProperty("workspaceId");
  });

  it("uses the boundary for a LEGACY card id clicked by its owner", async () => {
    // Cards baked before canonical ids carry the raw Spaces id. The clicker is
    // still its owner, so this must go through the boundary — which only works
    // because eligibility compares the CANONICAL form of the baked id, not the
    // baked form itself.
    state.question = { ...(state.question as Record<string, unknown>), userId: "spaces-clicker" };
    const { status, runs, viaBoundary } = await clickUserAnswer({ cardUserId: "spaces-clicker" });
    expect(status).toBe(200);
    expect(runs).toHaveLength(0);
    expect(viaBoundary).toHaveLength(1);
    expect(viaBoundary[0]!["authenticatedUserId"]).toBe("u-clicker");
  });

  it("falls back to the old path when scoped and unscoped users disagree", async () => {
    // The real hazard: the actor's user resolves workspace-scoped, the card's
    // baked id resolves unscoped. S1 would refuse, so the migration must keep
    // today's call rather than fail a legitimate click.
    state.scopedSuffix = "-ws";
    state.question = { ...(state.question as Record<string, unknown>), userId: "spaces-clicker" };
    const { status, runs, viaBoundary } = await clickUserAnswer({ cardUserId: "spaces-clicker" });
    expect(status).toBe(200);
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(1);
    // Unmigrated shape: identity in `who` and in the body, as before.
    expect(runs[0]!.who["userId"]).toBe("spaces-clicker");
    expect(runs[0]!.body["userId"]).toBe("spaces-clicker");
  });

  it("falls back to the old path when the subject's org is not the actor's", async () => {
    state.subjectOrg = "org-OTHER";
    const { status, runs, viaBoundary } = await clickUserAnswer();
    expect(status).toBe(200);
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.body["orgId"]).toBe("org-OTHER");
  });
});

describe("a click has to pass every ownership proof before anything runs", () => {
  it("refuses when the envelope names someone the token does not", async () => {
    // verifyAgentFlowClick: context.userId must be the token's sub.
    const { status, runs } = await clickUserAnswer({ envelopeUserId: "spaces-other" });
    expect(status).toBe(401);
    expect(runs).toHaveLength(0);
  });

  it("refuses when the card's subject is not the clicker", async () => {
    // matchesCallerUserId: the baked subject must be this clicker. The stored
    // record is moved to the same user so it AGREES with the card — otherwise
    // the questionSet.userId check below would catch this first and this test
    // would pass without exercising the gate it names.
    state.question = { ...(state.question as Record<string, unknown>), userId: "u-other" };
    const { runs } = await clickUserAnswer({ cardUserId: "u-other" });
    expect(runs).toHaveLength(0);
  });

  it("refuses when the server-side question belongs to someone else", async () => {
    // The third proof: the stored record has to agree too.
    state.question = { ...(state.question as Record<string, unknown>), userId: "u-other" };
    const { status, runs } = await clickUserAnswer();
    expect(status).toBe(403);
    expect(runs).toHaveLength(0);
  });

  it("refuses a card whose HMAC does not verify", async () => {
    state.signatureOk = false;
    const { status, runs } = await clickUserAnswer();
    expect(status).toBe(422);
    expect(runs).toHaveLength(0);
  });

  it("starts nothing when the question set is already consumed", async () => {
    state.question = null;
    const { runs } = await clickUserAnswer();
    expect(runs).toHaveLength(0);
  });

  it("refuses a token minted for another purpose", async () => {
    const { status, runs } = await clickUserAnswer({ prp: "event:APP_MENTIONED" });
    expect(status).toBe(401);
    expect(runs).toHaveLength(0);
  });
});

/**
 * Site 12 — the `start-goal` card. Same S1 rule as the continuation runs, with
 * one extra thing worth pinning: the ActiveGoal payload persisted for the
 * relooper must keep its identity even though the dispatch body loses it.
 */
describe("site 12: the goal card goes through the shared boundary", () => {
  /** Drive one start-goal click. No signed envelope => the legacy nonce path. */
  async function clickStartGoal(opts: { cardUserId?: string } = {}) {
    probes.runFor.length = 0;
    probes.startRun.length = 0;
    probes.persistedGoals.length = 0;
    const n = ++jtiSeq;
    const conv = `conv-g${n}`;
    const body = {
      actionId: "start-goal",
      values: {},
      context: {
        flowJSON: {
          data: {
            actionType: "start-goal",
            condition: "until the tests pass",
            agentSlug: "helper",
            spacesAppId: "app-1",
            channelId: "c-1",
            conversationId: conv,
            userId: opts.cardUserId ?? "u-clicker",
          },
        },
        messageId: `m-g${n}`,
        conversationId: conv,
        userId: "spaces-clicker",
      },
    };
    const bytes = Buffer.from(JSON.stringify(body), "utf8");
    const res = await fetch(`${baseUrl}/flow/agent/p-1/action`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-spaces-event": await clickToken(bytes) },
      body: bytes,
    });
    const mine = <T extends { body?: Record<string, unknown> }>(xs: T[]) =>
      xs.filter((x) => x.body?.["conversationId"] === conv);
    const count = () =>
      mine(probes.runFor).length + mine(probes.startRun as Array<{ body?: Record<string, unknown> }>).length;
    for (let quiet = 0, waited = 0; quiet < 4 && waited < 2500; waited += 25) {
      const before = count();
      await new Promise((r) => setTimeout(r, 25));
      quiet = count() === before ? quiet + 1 : 0;
    }
    return {
      status: res.status,
      runs: mine(probes.runFor),
      viaBoundary: mine(probes.startRun as Array<{ body?: Record<string, unknown> }>) as Array<Record<string, unknown>>,
    };
  }

  it("sends identity as an argument and strips it from the body", async () => {
    const { status, runs, viaBoundary } = await clickStartGoal();
    expect(status).toBe(200);
    expect(runs).toHaveLength(0);
    expect(viaBoundary).toHaveLength(1);
    const input = viaBoundary[0]!;
    expect(input["authenticatedUserId"]).toBe("u-clicker");
    expect(input["headerOrgId"]).toBe("org-1");
    expect(input["body"]).not.toHaveProperty("userId");
    expect(input["body"]).not.toHaveProperty("orgId");
    const { isVerifiedActor } = await import("../lib/run-actor.js");
    expect(isVerifiedActor(input["actor"])).toBe(true);
  });

  it("keeps the payload otherwise intact", async () => {
    const { viaBoundary } = await clickStartGoal();
    const body = viaBoundary[0]!["body"] as Record<string, unknown>;
    expect(body["callbackUrl"]).toContain("/webhook/result");
    expect(body["progressUrl"]).toContain("/webhook/progress");
    expect(body["task"]).toBe("work towards the goal");
    expect(body).toHaveProperty("fastMode");
    expect(body).not.toHaveProperty("eventType");
    expect(body).not.toHaveProperty("workspaceId");
  });

  it("persists the goal's identity on the ROW, and not inside its payload", async () => {
    // The row's own columns are what the refire trusts. The stashed payload is
    // allowlisted (lib/goal-run-payload.ts), so it carries no identity and no
    // credentials — inverted from the pre-Stage-2 expectation, where runPayload
    // held a copy of the user.
    await clickStartGoal();
    expect(probes.persistedGoals).toHaveLength(1);
    const stored = probes.persistedGoals[0]!;
    expect(stored["userId"]).toBe("u-clicker");
    expect(stored["orgId"]).toBe("org-1");
    const payload = stored["runPayload"] as Record<string, unknown>;
    expect(payload).not.toHaveProperty("userId");
    expect(payload).not.toHaveProperty("orgId");
    expect(payload).not.toHaveProperty("providerConfigs");
    // What a replay does need is still there.
    expect(payload["task"]).toBeTruthy();
    expect(payload["conversationId"]).toBeTruthy();
  });

  it("uses the boundary for a LEGACY card id clicked by its owner", async () => {
    // Only works because eligibility compares the CANONICAL form of the baked
    // id; comparing the baked form would refuse a legacy card's own owner.
    const { runs, viaBoundary } = await clickStartGoal({ cardUserId: "spaces-clicker" });
    expect(runs).toHaveLength(0);
    expect(viaBoundary).toHaveLength(1);
    expect(viaBoundary[0]!["authenticatedUserId"]).toBe("u-clicker");
  });

  it("falls back to the old path when scoped and unscoped users disagree", async () => {
    state.scopedSuffix = "-ws";
    const { runs, viaBoundary } = await clickStartGoal({ cardUserId: "spaces-clicker" });
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.who["userId"]).toBe("spaces-clicker");
    expect(runs[0]!.body["userId"]).toBe("spaces-clicker");
  });

  it("falls back to the old path when the subject's org is not the actor's", async () => {
    state.subjectOrg = "org-OTHER";
    const { runs, viaBoundary } = await clickStartGoal();
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.body["orgId"]).toBe("org-OTHER");
  });
});

/**
 * Site 13 — the `plan-approval` card. Its subject has the strongest provenance
 * of the four: the plan's owner comes from server-side state (a binding, else
 * the conversation session), never from the submitted flow JSON.
 */
describe("site 13: the plan card goes through the shared boundary", () => {
  async function clickPlanApproval(opts: { ownerUserId?: string } = {}) {
    probes.runFor.length = 0;
    probes.startRun.length = 0;
    const n = ++jtiSeq;
    const conv = `conv-p${n}`;
    const messageId = `m-p${n}`;
    // Server state: the outstanding card, and the session that owns the plan.
    state.activePlan = { messageId, todos: [{ id: "t1", title: "Do the thing" }], title: "Plan" };
    state.priorCtx = {
      senderId: opts.ownerUserId ?? "u-clicker",
      agentSlug: "helper",
      spacesAppId: "app-1",
      channelId: "c-1",
      conversationId: conv,
    };
    const body = {
      actionId: "plan-approve",
      values: { plan: ["t1"] },
      context: {
        flowJSON: { data: { actionType: "plan-approval", agentSlug: "helper", conversationId: conv } },
        messageId,
        conversationId: conv,
        userId: "spaces-clicker",
      },
    };
    const bytes = Buffer.from(JSON.stringify(body), "utf8");
    const res = await fetch(`${baseUrl}/flow/agent/p-1/action`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-spaces-event": await clickToken(bytes) },
      body: bytes,
    });
    const mine = <T extends { body?: Record<string, unknown> }>(xs: T[]) =>
      xs.filter((x) => x.body?.["conversationId"] === conv);
    const count = () =>
      mine(probes.runFor).length + mine(probes.startRun as Array<{ body?: Record<string, unknown> }>).length;
    for (let quiet = 0, waited = 0; quiet < 4 && waited < 2500; waited += 25) {
      const before = count();
      await new Promise((r) => setTimeout(r, 25));
      quiet = count() === before ? quiet + 1 : 0;
    }
    return {
      status: res.status,
      runs: mine(probes.runFor),
      viaBoundary: mine(probes.startRun as Array<{ body?: Record<string, unknown> }>) as Array<Record<string, unknown>>,
    };
  }

  it("sends identity as an argument and strips it from the body", async () => {
    const { runs, viaBoundary } = await clickPlanApproval();
    expect(runs).toHaveLength(0);
    expect(viaBoundary).toHaveLength(1);
    const input = viaBoundary[0]!;
    expect(input["authenticatedUserId"]).toBe("u-clicker");
    expect(input["headerOrgId"]).toBe("org-1");
    expect(input["body"]).not.toHaveProperty("userId");
    expect(input["body"]).not.toHaveProperty("orgId");
    const { isVerifiedActor } = await import("../lib/run-actor.js");
    expect(isVerifiedActor(input["actor"])).toBe(true);
  });

  it("keeps the payload otherwise intact", async () => {
    const { viaBoundary } = await clickPlanApproval();
    const body = viaBoundary[0]!["body"] as Record<string, unknown>;
    expect(body["callbackUrl"]).toContain("/webhook/result");
    expect(body["progressUrl"]).toContain("/webhook/progress");
    expect(body["mode"]).toBe("auto");
    expect(body["planContinuation"]).toBe(true);
    expect(body["task"]).toContain("Do the thing");
    expect(body).not.toHaveProperty("eventType");
    expect(body).not.toHaveProperty("workspaceId");
  });

  it("uses the boundary for a LEGACY owner id held in server state", async () => {
    const { runs, viaBoundary } = await clickPlanApproval({ ownerUserId: "spaces-clicker" });
    expect(runs).toHaveLength(0);
    expect(viaBoundary).toHaveLength(1);
    expect(viaBoundary[0]!["authenticatedUserId"]).toBe("u-clicker");
  });

  it("falls back to the old path when scoped and unscoped users disagree", async () => {
    state.scopedSuffix = "-ws";
    const { runs, viaBoundary } = await clickPlanApproval({ ownerUserId: "spaces-clicker" });
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.who["userId"]).toBe("spaces-clicker");
    expect(runs[0]!.body["userId"]).toBe("spaces-clicker");
  });

  it("falls back to the old path when the subject's org is not the actor's", async () => {
    state.subjectOrg = "org-OTHER";
    const { runs, viaBoundary } = await clickPlanApproval();
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.body["orgId"]).toBe("org-OTHER");
  });
});

/**
 * Site 11 — the agent-call card. One agent proposes running another; a user
 * clicks Run. This is the only flow path that needs `eventType: APP_MENTIONED`,
 * which `flowCard` is granted none of, so it mints the narrower `agentCall`
 * actor from the same verified click plus the card's own hmac.
 */
async function clickAgentCall(
  opts: { actionId?: string; messageId?: string; envelopeUserId?: string; targetSlug?: string } = {},
) {
  probes.runFor.length = 0;
  probes.startRun.length = 0;
  const n = ++jtiSeq;
  const conv = `conv-${n}`;
  const body = {
    actionId: opts.actionId ?? "agent-call-run",
    context: {
      flowJSON: {
        data: {
          actionType: "agent-call",
          targetAgentSlug: opts.targetSlug ?? "helper",
          targetAgentName: "Helper",
          proposerAgentSlug: "proposer",
          spacesAppId: "app-1",
          conversationId: conv,
          channelId: "c-1",
          task: "run the thing",
          signature: "card-hmac",
        },
      },
      messageId: opts.messageId ?? `m-call-${n}`,
      conversationId: conv,
      userId: opts.envelopeUserId ?? "spaces-clicker",
    },
  };
  const bytes = Buffer.from(JSON.stringify(body), "utf8");
  const res = await fetch(`${baseUrl}/flow/agent/p-1/action`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-spaces-event": await clickToken(bytes) },
    body: bytes,
  });
  const mine = <T extends { body?: Record<string, unknown> }>(xs: T[]) =>
    xs.filter((x) => x.body?.["conversationId"] === conv);
  const count = () => mine(probes.runFor).length + mine(probes.startRun as Array<{ body?: Record<string, unknown> }>).length;
  for (let quiet = 0, waited = 0; quiet < 4 && waited < 2500; waited += 25) {
    const before = count();
    await new Promise((r) => setTimeout(r, 25));
    quiet = count() === before ? quiet + 1 : 0;
  }
  return {
    status: res.status,
    conv,
    runs: mine(probes.runFor),
    viaBoundary: mine(probes.startRun as Array<{ body?: Record<string, unknown> }>) as Array<Record<string, unknown>>,
  };
}

describe("site 11: the agent-call card goes through the shared boundary", () => {
  it("dispatches via dispatchSpacesRun, not the direct call", async () => {
    const { status, runs, viaBoundary } = await clickAgentCall();
    expect(status).toBe(200);
    expect(viaBoundary).toHaveLength(1);
    expect(runs).toHaveLength(0);
  });

  it("carries eventType APP_MENTIONED — the capability this site exists for", async () => {
    // flowCard is granted no event type, so this field surviving the boundary
    // IS the proof that the narrower agentCall actor was the one used.
    const { viaBoundary } = await clickAgentCall();
    expect((viaBoundary[0]!["body"] as Record<string, unknown>)["eventType"]).toBe("APP_MENTIONED");
  });

  it("acts for the token's clicker, in the token's org", async () => {
    const { viaBoundary } = await clickAgentCall();
    expect(viaBoundary[0]).toMatchObject({ authenticatedUserId: "u-clicker", headerOrgId: "org-1" });
  });

  it("carries a sealed agentCall actor naming the TARGET agent", async () => {
    const { viaBoundary } = await clickAgentCall();
    expect(viaBoundary[0]!["actor"]).toMatchObject({
      kind: "agentCall",
      userId: "u-clicker",
      orgId: "org-1",
      agentSlug: "helper",
    });
  });

  it("sends no userId or orgId in the body", async () => {
    const { viaBoundary } = await clickAgentCall();
    const body = viaBoundary[0]!["body"] as Record<string, unknown>;
    expect(body["userId"]).toBeUndefined();
    expect(body["orgId"]).toBeUndefined();
  });

  it("keeps the delivery and idempotency fields the card dispatch relies on", async () => {
    const { viaBoundary } = await clickAgentCall();
    expect(viaBoundary[0]!["body"]).toMatchObject({
      task: "run the thing",
      channelId: "c-1",
      agentSlug: "helper",
      callbackUrl: "http://claw.invalid/claw/api/v1/webhook/result",
      progressUrl: "http://claw.invalid/claw/api/v1/webhook/progress",
      fastMode: false,
    });
    const body = viaBoundary[0]!["body"] as Record<string, unknown>;
    // Both derive from the card's messageId and keep the run idempotent.
    expect(typeof body["traceId"]).toBe("string");
    expect(body["idempotencyKey"]).toBe(body["traceId"]);
  });

  it("is still an internal run, as the direct call was", async () => {
    const { viaBoundary } = await clickAgentCall();
    expect(viaBoundary[0]!["isInternalRun"]).toBe(true);
  });

  it("registers run recovery for the session the BOUNDARY started", async () => {
    // Run durability is the one effect of this tail that nothing else asserts,
    // and the migration changed which call produced `run`. Mocked so the
    // queue-backed worker does not run here, but RECORDED so a regression that
    // skipped registration, or registered the wrong session, fails.
    const { conv } = await clickAgentCall();
    const mine = probes.recovery.filter(
      (r) => (r["dispatchPayload"] as Record<string, unknown> | undefined)?.["conversationId"] === conv,
    );
    expect(mine).toHaveLength(1);
    // sess-b* is the boundary's session; sess-* is runFor's. Registering the
    // latter would mean recovery tracked a run that never started.
    expect(String(mine[0]!["rootSessionId"])).toMatch(/^sess-b/);
  });

  it("recovery keeps the full dispatch payload, identity included", async () => {
    // Deliberately NOT the identity-stripped body the boundary received: the
    // recovery worker re-dispatches this payload itself, so it still carries
    // what that path needs. Pinned here because that retry path is a separate
    // run-start that does not go through the boundary (follow-up, not this PR).
    const { conv } = await clickAgentCall();
    const reg = probes.recovery.find(
      (r) => (r["dispatchPayload"] as Record<string, unknown> | undefined)?.["conversationId"] === conv,
    );
    expect(reg).toBeDefined();
    expect(reg!["dispatchPayload"]).toMatchObject({
      task: "run the thing",
      agentSlug: "helper",
      channelId: "c-1",
      eventType: "APP_MENTIONED",
      userId: "u-clicker",
      orgId: "org-1",
    });
    expect(reg!["sessionContext"]).toMatchObject({
      agentSlug: "helper",
      agentOrgId: "org-1",
      senderId: "u-clicker",
      conversationId: conv,
    });
  });
});

describe("site 11: the subject never comes from the card's unsigned fields", () => {
  it("falls back to today's direct call when the target's org is not the click's", async () => {
    // The target row is resolved in the PROPOSER's org, and the proposer is
    // looked up from the card's UNSIGNED spacesAppId. When that org is not the
    // token-proven one, the boundary is not used at all — so the unsigned field
    // can never become the run's authority.
    state.subjectOrg = "org-OTHER";
    const { runs, viaBoundary } = await clickAgentCall();
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.who).toMatchObject({ userId: "u-clicker" });
  });

  it("falls back when the click's user and the caller resolve differently", async () => {
    // Workspace-scoped (token) vs unscoped (click context) resolution can
    // disagree; a divergence keeps today's call rather than picking a winner.
    state.scopedSuffix = "-scoped";
    const { runs, viaBoundary } = await clickAgentCall();
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(1);
  });

  it("dispatches with the org the click proved, not whatever the card selected", async () => {
    // Under the equality gate both sources hold the same value, so this pins the
    // observable rather than distinguishing the two sources. The divergence test
    // above is what detects sourcing the subject from the target row.
    const { viaBoundary } = await clickAgentCall();
    expect(viaBoundary[0]!["headerOrgId"]).toBe("org-1");
  });
});

describe("site 11: every upstream check still blocks the dispatch", () => {
  it("runs nothing when the card hmac does not verify", async () => {
    state.signatureOk = false;
    const { status, runs, viaBoundary } = await clickAgentCall();
    expect(status).toBe(422);
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(0);
  });

  it("runs nothing for Dismiss", async () => {
    const { runs, viaBoundary } = await clickAgentCall({ actionId: "agent-call-dismiss" });
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(0);
  });

  it("runs nothing for an unknown agent-call action", async () => {
    const { status, runs, viaBoundary } = await clickAgentCall({ actionId: "agent-call-whatever" });
    expect(status).toBe(400);
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(0);
  });

  it("runs nothing on a second click of the same card", async () => {
    const messageId = "m-call-once";
    const first = await clickAgentCall({ messageId });
    expect(first.viaBoundary).toHaveLength(1);
    const second = await clickAgentCall({ messageId });
    expect(second.viaBoundary).toHaveLength(0);
    expect(second.runs).toHaveLength(0);
  });
});

describe("site 11: a boundary refusal is terminal", () => {
  it("does not retry through runFor when the boundary refuses", async () => {
    state.startRunRefusal = { ok: false, status: 403, error: "subject mismatch" };
    const { status, runs, viaBoundary } = await clickAgentCall();
    // It reached the boundary once, was refused, and stopped there.
    expect(viaBoundary).toHaveLength(1);
    expect(runs).toHaveLength(0);
    // The existing failure path still reports it to the clicker.
    expect(status).toBe(422);
  });
});
