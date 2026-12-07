import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";

/**
 * A route harness for the plan continuation — Turn 2, auto-dispatched from POST
 * /webhook/result when a plan-mode Turn 1 finishes with a TRIVIAL plan.
 *
 * It boots the REAL webhookRouter and drives the REAL /result handler, so what
 * executes is the real thing: the plan branch's own gates (responseMode
 * "conversation" + mode "plan"), the real actorFromResultCallback sealing an
 * actor from the AgentRun row, the principal==subject eligibility test, and the
 * dispatch itself.
 *
 * Only the edges are stubbed — Spaces HTTP, the run layer, Redis, the DB.
 * `startRun` and `runFor` are both observed, because WHICH of the two a turn
 * takes is the behaviour under test: the shared boundary (dispatchSpacesRun →
 * startRun) when principal and subject agree, and today's direct `runFor` call
 * when they diverge.
 */

const probes = vi.hoisted(() => ({
  /** Dispatches that took today's direct path. */
  runFor: [] as Array<{ body: Record<string, unknown>; who: Record<string, unknown> }>,
  /** Dispatches that went through the shared boundary. */
  startRun: [] as Array<Record<string, unknown>>,
  /** Spaces app calls, so the plan card post can be asserted and fed a messageId. */
  appFetch: [] as Array<{ path: string; body: Record<string, unknown> }>,
  /** Sessions registered after a successful dispatch. */
  sessions: [] as Array<{ sessionId: string; ctx: Record<string, unknown> }>,
  /** The "working" pill Turn 2 lights immediately. */
  working: [] as Array<Record<string, unknown>>,
}));

const state = vi.hoisted(() => ({
  /** The AgentRun row the real actor resolver seals the principal from. */
  run: null as null | Record<string, unknown>,
  /** The session context the /result handler resolves for this session. */
  ctx: null as null | Record<string, unknown>,
  /** What the run layer answers. Set to a refusal to exercise the failure path. */
  startRunResult: { ok: true } as Record<string, unknown>,
  /** The org the server-side lookups answer with. null ⇒ no org is resolvable. */
  orgLookup: "org-1" as string | null,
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
    runRecoveryMaxRetries: 1,
    runRecoveryTimeoutMs: 1000,
    runRecoveryBackoffMs: 10,
  },
}));

vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
  createTraceId: () => "trace-1",
}));

// The two rows ensureSessionContextOrg reads to fill a session's org (the agent
// row first, the sender's own row otherwise). `state.orgLookup` drives both, so
// "no org is resolvable anywhere" is reachable.
vi.mock("../db.js", () => ({
  prisma: {
    agent: {
      findUnique: vi.fn(async () =>
        state.orgLookup
          ? { id: "agent-1", slug: "helper", name: "Helper", orgId: state.orgLookup, spacesAppId: null, isDefault: false, config: null }
          : null,
      ),
      findFirst: vi.fn(async () => null),
      findMany: vi.fn(async () => []),
    },
    user: { findUnique: vi.fn(async () => (state.orgLookup ? { orgId: state.orgLookup } : null)) },
  },
}));

// Every repository method the plan branch touches resolves to null; the one that
// matters is findBySessionId, because it feeds the REAL actor resolver.
vi.mock("../repositories/index.js", () => {
  const stub = (overrides: Record<string, unknown> = {}) =>
    new Proxy(overrides, {
      get: (t, k: string) => (k in t ? (t as Record<string, unknown>)[k] : vi.fn(async () => null)),
      has: () => true,
    });
  const explicit: Record<string, unknown> = {
    agentRunRepository: stub({ findBySessionId: vi.fn(async () => state.run) }),
  };
  return new Proxy(explicit, {
    get: (t, k: string) => (k in t ? (t as Record<string, unknown>)[k] : stub()),
    has: () => true,
  });
});
vi.mock("../repositories/agentRunRepository.js", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return {
    ...actual,
    agentRunRepository: {
      ...(actual["agentRunRepository"] as Record<string, unknown>),
      findBySessionId: vi.fn(async () => state.run),
    },
  };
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
    // The periodic queue drain reads a set and maps over it; the catch-all below
    // would answer null and make that an unhandled rejection in the background.
    smembers: async () => [],
  };
  const conn = new Proxy(known, { get: (t, k: string) => (k in t ? t[k] : async () => null), has: () => true });
  return { redisService: { getConnection: () => conn } };
});

vi.mock("../lib/users-jit.js", () => ({
  resolveClawUserIdForSpacesIdentity: vi.fn(async (id: string) => id),
  spacesUserIdForClawUser: vi.fn(async () => "spaces-u1"),
  ensureUserExists: vi.fn(async () => null),
  getWorkspaceIdForUser: vi.fn(async () => "ws-1"),
}));

// The middlewares guarding /result are satisfied upstream of anything this
// harness is about, so both pass through.
vi.mock("../lib/service-assertion.js", () => ({
  requireRuntime: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireSpacesService: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireAnyService: (_req: unknown, _res: unknown, next: () => void) => next(),
  callerService: vi.fn(() => "runtime"),
  serviceAuthHeaders: vi.fn(() => ({})),
  signWithServiceKey: vi.fn(() => "sig"),
  verifyServiceAssertion: vi.fn(() => ({ ok: true })),
}));

vi.mock("../middleware/require-auth.js", () => ({
  requireResultToken: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  requireAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireUserAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireClawAdmin: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

vi.mock("../services/goalRelooper.js", () => ({
  recordTurnAndDecide: vi.fn(async () => null),
  normalizeGoalCondition: vi.fn((c: unknown) => String(c ?? "")),
  persistGoalStart: vi.fn(async () => undefined),
  handleSlashCommandBeforeRun: vi.fn(async () => ({ kind: "goalStarted", firstTurnTask: "t", condition: "c" })),
}));

vi.mock("../lib/provider-resolution.js", () => ({
  resolveProvidersForDispatch: vi.fn(async () => ({
    providerConfigs: { claude: { apiKey: "fresh", model: "m" } },
    runtimeProviderOrder: ["claude"],
    resolvedParentProvider: "claude",
    providerScope: {},
    subagentProviderMode: "inherit",
    userDeferredToAgent: false,
    agentProviderOrder: [],
    mentionSpeed: "default",
  })),
  personalProviderDispatch: vi.fn(() => ({})),
}));

vi.mock("../lib/goal-phase.js", () => ({
  postGoalPhase: vi.fn(async () => undefined),
  USE_EPHEMERAL_PROGRESS: false,
}));

// Deterministic, so the dispatched fastMode can be asserted as a real value
// rather than whatever a DB lookup happened to answer.
vi.mock("../lib/fast-mode.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  resolveFastMode: vi.fn(async () => false),
}));

vi.mock("../lib/run-control.js", () => ({
  runFor: vi.fn(async (body: Record<string, unknown>, who: Record<string, unknown>) => {
    probes.runFor.push({ body, who });
    return { ok: true, sessionId: `sess-r${probes.runFor.length}` };
  }),
  cancelRun: vi.fn(async () => ({ ok: true })),
}));

vi.mock("../lib/start-run.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  startRun: vi.fn(async (input: Record<string, unknown>) => {
    probes.startRun.push(input);
    return state.startRunResult["ok"]
      ? { ok: true, sessionId: `sess-b${probes.startRun.length}` }
      : state.startRunResult;
  }),
}));

vi.mock("../surfaces/spaces/attachments.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  prepareAgentResultForPosting: vi.fn(async (text: string) => ({ text, attachments: [] })),
}));

vi.mock("../surfaces/spaces/post-message.js", () => ({
  postAgentMessage: vi.fn(async () => ({ ok: true, messageId: "m-1" })),
  editAgentMessage: vi.fn(async () => ({ ok: true })),
}));

// The plan card is posted with spacesAppFetch, not postAgentMessage, and the
// branch needs a messageId back — without one it logs and carries on, so this
// returns one to keep the harness on the real path.
vi.mock("../surfaces/spaces/client.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  spacesAppFetch: vi.fn(async (path: string, body: Record<string, unknown>) => {
    probes.appFetch.push({ path, body });
    return { messageId: "plan-card-1" };
  }),
  spacesAppFetchGet: vi.fn(async () => ({})),
  emitAgentWorkingSignal: vi.fn(async (opts: Record<string, unknown>) => {
    probes.working.push(opts);
  }),
}));

vi.mock("../lib/session-context.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  getSession: vi.fn(async () => state.ctx),
  setSession: vi.fn(async (sessionId: string, ctx: Record<string, unknown>) => {
    probes.sessions.push({ sessionId, ctx });
  }),
  getSessionByConv: vi.fn(async () => state.ctx),
  resolveSessionContext: vi.fn(async () => state.ctx),
}));

vi.mock("../lib/spaces-agent-client.js", () => ({
  findPrincipalById: vi.fn(async () => null),
  primeAgentAuthFromEvent: vi.fn(async () => null),
  getSpacesAuthForAgent: vi.fn(async () => null),
  getAgentAuth: vi.fn(async () => null),
}));

vi.mock("./servers.js", () => ({ isVisibleToUser: vi.fn(() => true), parseConnectorMeta: vi.fn(() => ({})) }));
vi.mock("./tools.js", () => ({ buildAvailableToolsCatalog: vi.fn(() => ({})) }));
vi.mock("@prisma/client", () => ({ Prisma: { JsonNull: Symbol("JsonNull") }, PrismaClient: class {} }));
vi.mock("../services/storageService.js", () => ({
  gcsService: {
    uploadFile: vi.fn(async () => ({})),
    getSignedUrl: vi.fn(async () => "https://storage.invalid/s"),
    downloadFile: vi.fn(async () => Buffer.alloc(0)),
    deleteFile: vi.fn(async () => undefined),
  },
}));

const { webhookRouter } = await import("./webhook.js");

let baseUrl: string;
let server: ReturnType<typeof express>;

beforeAll(async () => {
  server = express();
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
  baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  (server as unknown as { _listener: unknown })._listener = listener;
});

afterAll(async () => {
  const listener = (server as unknown as { _listener?: { close: (cb: () => void) => void } })._listener;
  if (listener) await new Promise<void>((resolve) => listener.close(() => resolve()));
});

const TODOS = [
  { id: "t1", title: "Read the file" },
  { id: "t2", title: "Fix the typo" },
];

/** POST a finished plan-mode Turn 1 to /webhook/result and return what it dispatched. */
async function finishPlanTurn(over: Record<string, unknown> = {}) {
  probes.runFor.length = 0;
  probes.startRun.length = 0;
  probes.appFetch.length = 0;
  probes.sessions.length = 0;
  probes.working.length = 0;
  const res = await fetch(`${baseUrl}/webhook/result`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-session-token": "tok" },
    body: JSON.stringify({
      sessionId: "s-1",
      status: "completed",
      result: "Here is the plan.",
      pendingPlan: { title: "Tidy up", todos: TODOS, trivial: true },
      ...over,
    }),
  });
  // The dispatch is awaited inside the handler, but the session registration and
  // the working pill that follow it are not — settle before asserting.
  const count = () => probes.runFor.length + probes.startRun.length + probes.appFetch.length + probes.sessions.length;
  for (let quiet = 0, waited = 0; quiet < 4 && waited < 3000; waited += 25) {
    const before = count();
    await new Promise((r) => setTimeout(r, 25));
    quiet = count() === before ? quiet + 1 : 0;
  }
  return { status: res.status, runs: probes.runFor, viaBoundary: probes.startRun };
}

beforeEach(() => {
  state.startRunResult = { ok: true };
  state.orgLookup = "org-1";
  // Agrees with the session below: this is the principal==subject case.
  state.run = { userId: "u-1", orgId: "org-1", agentSlug: "helper" };
  state.ctx = {
    conversationId: "conv-1",
    agentSlug: "helper",
    agentOrgId: "org-1",
    agentId: "agent-1",
    agentName: "Helper",
    senderId: "u-1",
    senderName: "Sender",
    channelId: "c-1",
    channelName: "c-1",
    task: "tidy the repo",
    mentionedUserId: "bot-1",
    spacesAppId: "app-1",
    spacesAppUserId: "bot-1",
    // The two gates that make this a plan continuation at all.
    responseMode: "conversation",
    mode: "plan",
    bot: { clawAgentId: "agent-1", workspaceId: "ws-1" },
  };
});

describe("a trivial plan's Turn 2 dispatches through the shared boundary", () => {
  it("goes through dispatchSpacesRun, not the direct runFor call", async () => {
    const { viaBoundary, runs } = await finishPlanTurn();
    expect(viaBoundary).toHaveLength(1);
    expect(runs).toHaveLength(0);
  });

  it("acts for the sender, proven server-side rather than taken from a body", async () => {
    const { viaBoundary } = await finishPlanTurn();
    expect(viaBoundary[0]).toMatchObject({
      authenticatedUserId: "u-1",
      headerOrgId: "org-1",
    });
  });

  it("carries the sealed continuation actor, so the run is attributed", async () => {
    const { viaBoundary } = await finishPlanTurn();
    expect(viaBoundary[0]!["actor"]).toMatchObject({
      kind: "continuation",
      userId: "u-1",
      orgId: "org-1",
      parentSessionId: "s-1",
    });
  });

  it("is still an internal run, as the direct call was", async () => {
    // isInternalRun comes from the actor's runShaping grant now, not a literal.
    // A continuation that lost it would be refused as an external caller.
    const { viaBoundary } = await finishPlanTurn();
    expect(viaBoundary[0]!["isInternalRun"]).toBe(true);
  });

  it("posts the plan card before dispatching, as it did before", async () => {
    await finishPlanTurn();
    expect(probes.appFetch.map((c) => c.path)).toContain("/chat/postMessage");
  });

  it("registers Turn 2's session and lights the working pill", async () => {
    const { viaBoundary } = await finishPlanTurn();
    const turn2 = viaBoundary[0] as Record<string, unknown>;
    expect(turn2).toBeDefined();
    // The session is registered under the NEW sessionId the dispatch returned.
    const registered = probes.sessions.find((s) => s.sessionId === "sess-b1");
    expect(registered).toBeDefined();
    expect(registered!.ctx).toMatchObject({ mode: "auto", planMessageId: "plan-card-1" });
    expect(probes.working.map((w) => w["sessionId"])).toContain("sess-b1");
  });
});

describe("identity cannot ride in the body", () => {
  it("sends no userId or orgId to the run layer", async () => {
    // The boundary REFUSES a body carrying either (surfaces/spaces/schema.ts
    // IDENTITY_FIELDS), so a dispatch that reached startRun at all is already
    // evidence — this pins the body itself.
    const { viaBoundary } = await finishPlanTurn();
    const body = viaBoundary[0]!["body"] as Record<string, unknown>;
    expect(body["userId"]).toBeUndefined();
    expect(body["orgId"]).toBeUndefined();
  });

  it("is not refused for overreach: callbackUrl and progressUrl are granted", async () => {
    // Both are gated fields. A continuation actor is granted them, and Turn 2's
    // live plan-card progress depends on progressUrl surviving the migration.
    const { viaBoundary } = await finishPlanTurn();
    const body = viaBoundary[0]!["body"] as Record<string, unknown>;
    expect(body["callbackUrl"]).toBe("http://claw.invalid/claw/api/v1/webhook/result");
    expect(body["progressUrl"]).toBe("http://claw.invalid/claw/api/v1/webhook/progress");
  });

  it("preserves every non-identity field of the continuation payload", async () => {
    const { viaBoundary } = await finishPlanTurn();
    expect(viaBoundary[0]!["body"]).toMatchObject({
      task: "Execute this approved plan:\n1. Read the file\n2. Fix the typo",
      conversationId: "conv-1",
      channelId: "c-1",
      agentSlug: "helper",
      mode: "auto",
      planContinuation: true,
      fastMode: false,
    });
  });
});

describe("principal and subject must agree", () => {
  it("falls back to today's direct call when the run's owner is not the sender", async () => {
    // The session says the sender is u-1; the AgentRun row says someone else
    // owns the run. Picking either would be a guess, so the boundary is not
    // used and today's behaviour is kept rather than refusing a plan.
    state.run = { userId: "u-OTHER", orgId: "org-1", agentSlug: "helper" };
    const { viaBoundary, runs } = await finishPlanTurn();
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.who).toMatchObject({ userId: "u-1" });
  });

  it("falls back when the run's org is not the agent's", async () => {
    // Today orgId rides in the body and is IGNORED for a human-owned run — the
    // run layer resolves the owner's own org. Supplying it as the subject is
    // only a no-op while the two agree, so a divergence keeps the old call.
    state.run = { userId: "u-1", orgId: "org-OTHER", agentSlug: "helper" };
    const { viaBoundary, runs } = await finishPlanTurn();
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(1);
  });

  it("takes the subject's org from the agent record when the session carries none", async () => {
    // /result fills a session's missing org from the AGENT row before the plan
    // branch reads it (ensureSessionContextOrg), so the subject's org is a
    // server-side lookup on every path through here — never a blob value that
    // survived from whatever wrote the session.
    state.ctx = { ...(state.ctx as Record<string, unknown>), agentOrgId: undefined };
    const { viaBoundary, runs } = await finishPlanTurn();
    expect(viaBoundary).toHaveLength(1);
    expect(viaBoundary[0]).toMatchObject({ headerOrgId: "org-1" });
    expect(runs).toHaveLength(0);
  });

  it("falls back when no org can be resolved for the turn at all", async () => {
    // Neither the agent row nor the sender's row yields one. The boundary needs
    // an org to act in, and inventing one is not an option, so the old call
    // stands — which is what a plan in this state does today.
    state.ctx = { ...(state.ctx as Record<string, unknown>), agentOrgId: undefined };
    state.orgLookup = null;
    const { viaBoundary, runs } = await finishPlanTurn();
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(1);
  });

  it("falls back when no actor can be sealed from the run row", async () => {
    // No AgentRun for this session → no actor. That was already today's
    // behaviour (the run ran unattributed); it must not become a refusal.
    state.run = null;
    const { viaBoundary, runs } = await finishPlanTurn();
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.who["actor"]).toBeUndefined();
  });
});

describe("a boundary refusal is terminal", () => {
  it("does not retry through runFor when the boundary refuses", async () => {
    // The rule for every migrated site: a pre-dispatch divergence may keep the
    // old call, but an authorization refusal must not be retried around the
    // boundary — that would make the boundary advisory.
    state.startRunResult = { ok: false, status: 403, error: "subject mismatch" };
    const { viaBoundary, runs } = await finishPlanTurn();
    expect(viaBoundary).toHaveLength(1);
    expect(runs).toHaveLength(0);
  });

  it("registers no session and lights no pill for a refused Turn 2", async () => {
    state.startRunResult = { ok: false, status: 403, error: "subject mismatch" };
    await finishPlanTurn();
    expect(probes.sessions.some((s) => s.sessionId.startsWith("sess-"))).toBe(false);
    expect(probes.working).toHaveLength(0);
  });
});

describe("the plan branch's own gates still decide whether Turn 2 runs at all", () => {
  it("dispatches nothing for a non-trivial plan — that one waits for approval", async () => {
    const { viaBoundary, runs } = await finishPlanTurn({
      pendingPlan: { title: "Big", todos: TODOS, trivial: false },
    });
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(0);
  });

  it("dispatches nothing when the run was not in plan mode", async () => {
    state.ctx = { ...(state.ctx as Record<string, unknown>), mode: "auto" };
    const { viaBoundary, runs } = await finishPlanTurn();
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(0);
  });

  it("dispatches nothing for a twin turn — a twin never plans", async () => {
    // This is what makes principal==subject structurally true here: the only
    // writer of mode "plan" excludes USER_MENTIONED, and this gate is the
    // second half of that invariant.
    state.ctx = { ...(state.ctx as Record<string, unknown>), responseMode: "approval" };
    const { viaBoundary, runs } = await finishPlanTurn();
    expect(viaBoundary).toHaveLength(0);
    expect(runs).toHaveLength(0);
  });
});
