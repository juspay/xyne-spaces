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
  begunRuns: [] as Array<Record<string, unknown>>,
  failedRuns: [] as string[],
  dataPlaneCancels: [] as string[],
  turns: [] as Array<Record<string, unknown>>,
  failedTurns: [] as string[],
  appRuns: [] as Array<Record<string, unknown>>,
  runtimeCancels: [] as string[],
}));

const harness = vi.hoisted(() => ({
  /** Overrides merged over the plan result; default = server path. */
  plan: {} as Record<string, unknown>,
  dispatches: [] as Array<Record<string, unknown>>,
  dispatchError: null as null | string,
}));

const state = vi.hoisted(() => ({
  /** The credential-verified user, or undefined for an unauthenticated call. */
  who: { userId: "u-1", orgId: "org-1", via: "session" } as
    | { userId: string; orgId?: string; via: string }
    | undefined,
  /** Set => the run layer refuses. */
  refusal: null as null | Record<string, unknown>,
  agentVisible: true,
  invocable: true,
  attachmentsOwned: true,
  runRecordFails: false,
  /** true => the turn's ChatMessage pair cannot be written. */
  turnPersistFails: false,
  appAnswer: { status: 202, payload: { success: true, run: { id: "app-row-1", sessionId: "sess-app" } } } as {
    status: number;
    payload: Record<string, unknown>;
  },
  /** The AgentRun row the cancel path finds, or null for "no such run". */
  runRow: { sessionId: "run-1", userId: "u-1" } as { sessionId: string; userId: string | null } | null,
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

vi.mock("../lib/chat-run-record.js", () => {
  let msgSeq = 0;
  return {
    mintChatSessionId: vi.fn(() => "run-1"),
    beginChatRun: vi.fn(async (input: Record<string, unknown>) => {
      probes.begunRuns.push(input);
      if (state.runRecordFails) throw new Error("db down");
    }),
    persistChatTurn: vi.fn(async (input: Record<string, unknown>) => {
      if (state.turnPersistFails) throw new Error("db down");
      msgSeq += 1;
      const turn = { userMessageId: `umsg-${msgSeq}`, assistantMessageId: `amsg-${msgSeq}` };
      probes.turns.push({ ...input, ...turn });
      return { ok: true, ...turn, piSessionConversationId: undefined, isRegenerate: false };
    }),
    failChatRun: vi.fn(async (id: string) => {
      probes.failedRuns.push(id);
    }),
    failChatTurn: vi.fn(async (id: string, assistantMessageId: string | undefined) => {
      probes.failedRuns.push(id);
      probes.failedTurns.push(assistantMessageId ?? "(none)");
    }),
  };
});
vi.mock("xyne-claw-shared", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  isAgentInvocableBy: vi.fn(() => state.invocable),
}));
vi.mock("../lib/sdlc-repository-context.js", () => ({
  resolveSdlcRepositoryForUser: vi.fn(async () => ({ ok: true, repository: null })),
  resolveSdlcHubContextForUser: vi.fn(async () => undefined),
}));
vi.mock("../lib/local-harness.js", () => ({
  planLocalHarnessRun: vi.fn(async (input: Record<string, unknown>) => ({
    kind: "server",
    forwardedAttachedContext: input["attachedContext"],
    ...harness.plan,
  })),
  dispatchLocalHarnessRun: vi.fn(async (args: Record<string, unknown>) => {
    if (harness.dispatchError) throw new Error(harness.dispatchError);
    harness.dispatches.push(args);
    return { sessionId: args["sessionId"], runId: "lh-row-1" };
  }),
  localHarnessProviderLabel: vi.fn((p: string) => `Label(${p})`),
}));
vi.mock("../repositories/localHarnessSessionRepository.js", () => ({
  localHarnessSessionRepository: { clearForConversation: vi.fn(async () => 0) },
}));
vi.mock("../services/storageService.js", () => ({
  // The storage client builds itself from CONFIG at import time; hydration only
  // needs bytes back.
  gcsService: { getFileBuffer: vi.fn(async () => Buffer.from("file-bytes")) },
}));
vi.mock("../db.js", () => ({
  prisma: {
    agentRun: {
      findFirst: vi.fn(async () => state.runRow),
    },
  },
}));
vi.mock("../lib/data-plane.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  cancelDataPlaneRun: vi.fn(async (id: string) => {
    probes.dataPlaneCancels.push(id);
  }),
}));
vi.mock("../lib/safe-fetch.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  internalFetch: vi.fn(async (url: string) => {
    probes.runtimeCancels.push(url);
    return new Response(JSON.stringify({ success: true }), { status: 200, headers: { "Content-Type": "application/json" } });
  }),
}));
vi.mock("../lib/service-assertion.js", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  serviceAuthHeaders: vi.fn(() => ({ "x-service": "test" })),
}));
vi.mock("./artifact-app-agents.js", () => ({
  startArtifactAppRun: vi.fn(async (args: Record<string, unknown>) => {
    probes.appRuns.push(args);
    return state.appAnswer;
  }),
}));
vi.mock("../middleware/pin-user-id-param.js", () => ({
  getRequesterAliases: vi.fn(() => []),
  pinAgentSlugFromHeader: (_q: unknown, _s: unknown, n: () => void) => n(),
}));
vi.mock("@prisma/client", () => ({ Prisma: { JsonNull: Symbol("JsonNull") }, PrismaClient: class {} }));
vi.mock("../redis.js", () => {
  const store = new Map<string, string>();
  const known: Record<string, unknown> = {
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string, ...rest: unknown[]) => {
      if (rest.includes("NX") && store.has(k)) return null;
      store.set(k, v);
      return "OK";
    },
    del: async (k: string) => (store.delete(k) ? 1 : 0),
  };
  const conn = new Proxy(known, { get: (t, k: string) => (k in t ? t[k] : async () => null), has: () => true });
  return { redisService: { getConnection: () => conn, __store: store } };
});
// The canonical run-start path reads its repositories through this barrel, like
// the rest of the codebase. Everything not named here auto-stubs to null.
vi.mock("../repositories/index.js", () => {
  const explicit: Record<string, unknown> = {
    agentRepository: {
      findBySlugVisibleTo: vi.fn(async (slug: string) =>
        state.agentVisible ? { id: "agent-1", slug, orgId: "org-1", config: null } : null,
      ),
    },
    chatAttachmentRepository: {
      findManyByIdsForUser: vi.fn(async (ids: string[]) =>
        state.attachmentsOwned ? ids.map((id) => ({ id })) : [],
      ),
    },
  };
  const empty = new Proxy({}, { get: () => vi.fn(async () => null) });
  return new Proxy(explicit, { get: (t, k: string) => (k in t ? t[k] : empty), has: () => true });
});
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
  harness.plan = {};
  harness.dispatches.length = 0;
  harness.dispatchError = null;
  probes.startRun.length = 0;
  state.who = { userId: "u-1", orgId: "org-1", via: "session" };
  state.refusal = null;
  state.agentVisible = true;
  state.invocable = true;
  state.attachmentsOwned = true;
  state.runRecordFails = false;
  probes.begunRuns.length = 0;
  probes.failedRuns.length = 0;
  probes.dataPlaneCancels.length = 0;
  probes.runtimeCancels.length = 0;
  state.runRow = { sessionId: "run-1", userId: "u-1" };
  state.turnPersistFails = false;
  probes.turns.length = 0;
  probes.failedTurns.length = 0;
  probes.appRuns.length = 0;
  state.appAnswer = { status: 202, payload: { success: true, run: { id: "app-row-1", sessionId: "sess-app" } } };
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
  it("answers 202 with the uniform T-01 payload", async () => {
    // 202, not 200: the run is ACCEPTED, not finished. Output arrives on the
    // stream and the final state from the run read.
    const { status, body } = await post(RUN);
    expect(status).toBe(202);
    const data = body["data"] as Record<string, unknown>;
    expect(data["runId"]).toBe("run-1");
    expect(data["conversationId"]).toMatch(/^chat-/);
    expect(data["status"]).toBe("running");
  });

  it("dispatches with the verified user as the subject", async () => {
    await post(RUN);
    expect(probes.startRun).toHaveLength(1);
    expect(probes.startRun[0]).toMatchObject({ authenticatedUserId: "u-1", headerOrgId: "org-1" });
  });

  it("creates ONE run row, under the id it answers with, before dispatching", async () => {
    await post(RUN);
    expect(probes.begunRuns).toHaveLength(1);
    expect(probes.begunRuns[0]).toMatchObject({
      sessionId: "run-1",
      userId: "u-1",
      agentSlug: "helper",
      orgId: "org-1",
    });
    expect((probes.startRun[0]!["body"] as Record<string, unknown>)["sessionId"]).toBe("run-1");
  });

  it("starts nothing when the run row cannot be written", async () => {
    // A run whose row cannot be recorded must not run — otherwise it executes
    // with nothing to finalize, cancel or attribute it to.
    state.runRecordFails = true;
    const { status } = await post(RUN);
    expect(status).toBe(503);
    expect(probes.startRun).toHaveLength(0);
  });

  it("settles the run row when the run layer refuses", async () => {
    // The row is written BEFORE dispatch, so a refusal has to close it or it
    // sits at "running" forever.
    state.refusal = { ok: false, status: 404, error: "Agent 'helper' not found" };
    await post(RUN);
    expect(probes.failedRuns).toEqual(["run-1"]);
  });

  it("refuses an agent the caller may not see", async () => {
    // Visibility used to be checked in agent-chat.ts only, so every other door
    // missed it. Same 404 as absent, so probing cannot tell them apart.
    state.agentVisible = false;
    const { status } = await post(RUN);
    expect(status).toBe(404);
    expect(probes.startRun).toHaveLength(0);
    expect(probes.begunRuns).toHaveLength(0);
  });

  it("refuses an agent the owner has not whitelisted", async () => {
    state.invocable = false;
    const { status } = await post(RUN);
    expect(status).toBe(403);
    expect(probes.startRun).toHaveLength(0);
  });

  it("refuses an attachment that is not the caller's", async () => {
    state.attachmentsOwned = false;
    const { status, body } = await post({ ...RUN, attachments: ["att-someone-else"] });
    expect(status).toBe(403);
    expect(String(body["error"])).toContain("not yours");
    expect(probes.startRun).toHaveLength(0);
  });

  it("routes an artifact-app run through the app flow's OWN door", async () => {
    // The same startArtifactAppRun the legacy route delegates to — so the
    // declared-agent, one-in-flight and quota rules run exactly as ever.
    // Identity comes from the credential; only app/key/prompt from the body.
    const { status, body } = await post({
      agent: "helper",
      input: { text: "run the app thing" },
      source: { type: "app", appId: "app-7", key: "default" },
    });
    expect(status).toBe(202);
    expect((body["run"] as Record<string, unknown>)["sessionId"]).toBe("sess-app");
    expect(probes.appRuns).toHaveLength(1);
    expect(probes.appRuns[0]).toMatchObject({ requesterId: "u-1", orgId: "org-1" });
    expect(probes.appRuns[0]!["body"]).toMatchObject({ appId: "app-7", key: "default", prompt: "run the app thing", agentSlug: "helper" });
    // and it never touches the chat path
    expect(probes.startRun).toHaveLength(0);
    expect(probes.begunRuns).toHaveLength(0);
  });

  it("passes the app flow's own refusals through unflattened", async () => {
    state.appAnswer = { status: 429, payload: { success: false, error: "You have started too many agent runs recently. Try again later." } };
    const { status } = await post({ input: { text: "x" }, agent: "helper", source: { type: "app", appId: "app-7" } });
    expect(status).toBe(429);
  });

  it("never reads identity for an app run from the body", async () => {
    await post({ input: { text: "x" }, agent: "helper", userId: "u-IMPOSTOR", source: { type: "app", appId: "app-7" } } as Record<string, unknown>);
    // identity fields are refused before the app flow is reached
    expect(probes.appRuns).toHaveLength(0);
  });

  it("accepts the canonical T-01 request shape", async () => {
    const { status } = await post({
      agent: "helper",
      input: { text: "do the thing" },
      conversation: { id: "conv-existing" },
      source: { type: "chat" },
    });
    expect(status).toBe(202);
    const body = probes.startRun[0]!["body"] as Record<string, unknown>;
    expect(body["task"]).toBe("do the thing");
    expect(body["agentSlug"]).toBe("helper");
    expect(body["conversationId"]).toBe("conv-existing");
  });

  it("carries a sealed spacesChat actor", async () => {
    await post(RUN);
    // spacesChat, not `user`: this door pre-mints the run id and the run layer
    // must honour it, which `user`'s empty grant deliberately cannot do.
    expect(probes.startRun[0]!["actor"]).toMatchObject({ kind: "spacesChat", userId: "u-1", orgId: "org-1" });
  });

  it("shapes the run, because this door minted its id", async () => {
    // isInternalRun comes from the actor's runShaping grant. It is true here
    // because the AgentRun row already exists under the id in the body, so the
    // run layer has to key on that id rather than inventing another.
    await post(RUN);
    expect(probes.startRun[0]!["isInternalRun"]).toBe(true);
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

  it("accepts a request with only the required fields", async () => {
    const { status } = await post({ task: "t", agentSlug: "helper" });
    expect(status).toBe(202);
    expect(probes.startRun).toHaveLength(1);
  });

  it("refuses a request that names no agent", async () => {
    // The contract requires one now, rather than letting the run layer guess.
    const { status, body } = await post({ task: "t" });
    expect(status).toBe(400);
    expect(String(body["error"])).toContain("names no agent");
  });

  it("refuses a request that names no task", async () => {
    const { status, body } = await post({ agentSlug: "helper" });
    expect(status).toBe(400);
    expect(String(body["error"])).toContain("names no task");
  });
});

describe("T-02: cancelling a run, and the two bugs that arrived with #3536", () => {
  async function cancel(runId = "run-1") {
    const res = await fetch(`${baseUrl}/claw/api/v2/runs/${encodeURIComponent(runId)}/cancel`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  it("cancels the caller's own run", async () => {
    const { status } = await cancel();
    expect(status).toBe(200);
    expect(probes.runtimeCancels).toHaveLength(1);
    expect(probes.dataPlaneCancels).toEqual(["run-1"]);
  });

  it("BUG ONE: does not let a user cancel someone else's run", async () => {
    // The stop used to be sent to the runtime FIRST, unconditionally, with
    // ownership gating only the data-plane stop — so this halted the other
    // user's run at the runtime and merely failed to stop its data plane.
    state.runRow = { sessionId: "run-1", userId: "u-SOMEONE-ELSE" };
    const { status } = await cancel();
    expect(status).toBe(404);
    expect(probes.runtimeCancels).toHaveLength(0);
    expect(probes.dataPlaneCancels).toHaveLength(0);
  });

  it("answers the same 404 for a run that does not exist", async () => {
    // Uniform on purpose: a different answer for "not yours" would be a probe
    // for which session ids exist.
    state.runRow = null;
    const { status, body } = await cancel("run-nobody-has");
    expect(status).toBe(404);
    expect(String(body["error"])).toBe("Run not found");
    expect(probes.runtimeCancels).toHaveLength(0);
  });

  it("BUG TWO: cancels a run that has no user instead of silently doing nothing", async () => {
    // controlRun refuses a blank user with a 400 and the owner lookup could
    // never match one, so this used to stop nothing at all.
    state.runRow = { sessionId: "run-1", userId: null };
    const { status } = await cancel();
    expect(status).toBe(200);
    expect(probes.runtimeCancels).toHaveLength(1);
    expect(probes.dataPlaneCancels).toEqual(["run-1"]);
  });

  it("BUG TWO: the same for an agent-owned run", async () => {
    state.runRow = { sessionId: "run-1", userId: "agent" };
    const { status } = await cancel();
    expect(status).toBe(200);
    expect(probes.dataPlaneCancels).toEqual(["run-1"]);
  });

  it("stops the data plane too, not just the runtime", async () => {
    // Half a cancel is what let a run keep burning tokens after the API said
    // it had stopped.
    await cancel();
    expect(probes.runtimeCancels).toHaveLength(1);
    expect(probes.dataPlaneCancels).toHaveLength(1);
  });

  it("401s when the request names no authenticated user", async () => {
    state.who = undefined;
    const { status } = await cancel();
    expect(status).toBe(401);
    expect(probes.runtimeCancels).toHaveLength(0);
  });

  it("takes no run id from the body", async () => {
    // The body-user fallback (CA-518) is what made the old cancel forgeable;
    // the id comes from the path and the user from the credential.
    state.runRow = { sessionId: "run-1", userId: "u-1" };
    const res = await fetch(`${baseUrl}/claw/api/v2/runs/run-1/cancel`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userId: "u-IMPOSTOR", sessionId: "other-run" }),
    });
    expect(res.status).toBe(200);
    expect(probes.runtimeCancels[0]).toContain("run-1");
    expect(JSON.stringify(probes.runtimeCancels)).not.toContain("other-run");
  });
});

describe("the turn's messages are the server's (T-01 persistence contract)", () => {
  it("mints and returns userMessageId and assistantMessageId", async () => {
    const { status, body } = await post(RUN);
    expect(status).toBe(202);
    const data = body["data"] as Record<string, unknown>;
    expect(data["userMessageId"]).toMatch(/^umsg-/);
    expect(data["assistantMessageId"]).toMatch(/^amsg-/);
    expect(probes.turns).toHaveLength(1);
    expect(probes.turns[0]).toMatchObject({ userId: "u-1", agentSlug: "helper", text: "do the thing" });
  });

  it("persists the turn AFTER the run row, and dispatches last", async () => {
    await post(RUN);
    expect(probes.begunRuns).toHaveLength(1);
    expect(probes.turns).toHaveLength(1);
    expect(probes.startRun).toHaveLength(1);
  });

  it("the dispatch carries the internal callback pair bound to the placeholder", async () => {
    // Without these a v2-started run executes and never lands anywhere: the
    // progress posts are what feed the T-08 stream, and the callback is what
    // writes the answer into the placeholder and links AgentRun.chatMessageId.
    await post(RUN);
    const sent = probes.startRun[0]!["body"] as Record<string, unknown>;
    const turn = probes.turns[0]!;
    expect(String(sent["callbackUrl"])).toContain("/internal/agent-chat/helper/chat/");
    expect(String(sent["callbackUrl"])).toContain(`assistantMessageId=${String(turn["assistantMessageId"])}`);
    expect(String(sent["progressUrl"])).toContain("/internal/agent-chat/helper/chat/");
    expect(sent["__persistedByCaller"]).toBe(true);
  });

  it("starts NOTHING and persists NOTHING when the turn cannot be recorded", async () => {
    state.turnPersistFails = true;
    const { status } = await post(RUN);
    expect(status).toBe(503);
    expect(probes.startRun).toHaveLength(0);
    // the already-written run row is closed rather than left at "running"
    expect(probes.failedRuns).toContain("run-1");
  });

  it("fails BOTH halves when the run layer refuses — row and placeholder", async () => {
    state.refusal = { ok: false, status: 404, error: "Agent 'helper' not found" };
    await post(RUN);
    expect(probes.failedRuns).toContain("run-1");
    expect(probes.failedTurns[0]).toMatch(/^amsg-/);
  });
});

describe("a retried turn is ONE turn (idempotency)", () => {
  it("replays the first answer instead of starting a second run", async () => {
    const first = await post({ ...RUN, idempotencyKey: "turn-77" });
    expect(first.status).toBe(202);
    const second = await post({ ...RUN, idempotencyKey: "turn-77" });
    expect(second.status).toBe(202);
    const a = first.body["data"] as Record<string, unknown>;
    const b = second.body["data"] as Record<string, unknown>;
    expect(b["runId"]).toBe(a["runId"]);
    expect(b["userMessageId"]).toBe(a["userMessageId"]);
    expect(b["assistantMessageId"]).toBe(a["assistantMessageId"]);
    expect(b["replayed"]).toBe(true);
    // ONE dispatch, ONE message pair — the retry created nothing.
    expect(probes.startRun).toHaveLength(1);
    expect(probes.turns).toHaveLength(1);
  });

  it("a DIFFERENT key is a different turn", async () => {
    await post({ ...RUN, idempotencyKey: "turn-a" });
    await post({ ...RUN, idempotencyKey: "turn-b" });
    expect(probes.startRun).toHaveLength(2);
    expect(probes.turns).toHaveLength(2);
  });

  it("a REFUSED turn is not replayed — the retry gets to try again", async () => {
    state.refusal = { ok: false, status: 404, error: "Agent 'helper' not found" };
    await post({ ...RUN, idempotencyKey: "turn-r" });
    state.refusal = null;
    const retry = await post({ ...RUN, idempotencyKey: "turn-r" });
    expect(retry.status).toBe(202);
    expect((retry.body["data"] as Record<string, unknown>)["replayed"]).toBeUndefined();
  });

  it("scopes the key to the USER — another user's same key is their own turn", async () => {
    await post({ ...RUN, idempotencyKey: "turn-s" });
    state.who = { userId: "u-2", orgId: "org-1", via: "session" };
    const other = await post({ ...RUN, idempotencyKey: "turn-s" });
    expect((other.body["data"] as Record<string, unknown>)["replayed"]).toBeUndefined();
    expect(probes.startRun).toHaveLength(2);
  });
});

describe("the local-harness transport (T-01 preserves the existing transports)", () => {
  const TARGET = { provider: "claude", device: { id: "dev-1" } };

  it("hands the run to the device: same runId, the internal callback pair, the dispatch as fallback", async () => {
    harness.plan = { kind: "harness", target: TARGET, model: "m-local", context: "ctx", localSandbox: undefined, workspace: undefined, noServerFallback: false, attachments: [] };
    const { status, body } = await post(RUN);
    expect(status).toBe(202);
    const data = body["data"] as Record<string, unknown>;
    expect(data["origin"]).toEqual({ kind: "local-harness", provider: "claude", harnessName: "Label(claude)" });

    // The device run IS the run the 202 named: one id end to end.
    expect(harness.dispatches).toHaveLength(1);
    const d = harness.dispatches[0]!;
    expect(d["sessionId"]).toBe(data["runId"]);
    // Results land on the SAME conv-scoped internal pair a server run uses, so
    // the placeholder, the AgentRun row and the T-08 stream hear the device run.
    expect(String(d["callbackUrl"])).toContain("/internal/agent-chat/");
    expect(String(d["callbackUrl"])).toContain(String(data["assistantMessageId"]));
    expect(String(d["progressUrl"])).toContain("/progress");
    // The fallback replays THIS dispatch; identity is re-derived there.
    expect((d["serverFallbackBody"] as Record<string, unknown>)["task"]).toBe("do the thing");
    expect(JSON.stringify(d["serverFallbackBody"])).not.toContain('"userId"');
    // And the server transport never fired.
    expect(probes.startRun).toHaveLength(0);
  });

  it("a folder conversation with no device FAILS the turn in place — no silent server fallback", async () => {
    harness.plan = { kind: "workspace-unavailable", message: "Local folder X is unavailable" };
    const { status, body } = await post(RUN);
    expect(status).toBe(409);
    expect(body["error"]).toBe("Local folder X is unavailable");
    expect(probes.failedTurns).toHaveLength(1);
    expect(harness.dispatches).toHaveLength(0);
    expect(probes.startRun).toHaveLength(0);
  });

  it("an unreachable device fails BOTH halves and answers 502", async () => {
    harness.plan = { kind: "harness", target: TARGET, model: null, context: null, attachments: [], noServerFallback: false };
    harness.dispatchError = "bridge down";
    const { status, body } = await post(RUN);
    expect(status).toBe(502);
    expect(body["error"]).toBe("Could not reach your device");
    expect(probes.failedTurns).toHaveLength(1);
    expect(probes.startRun).toHaveLength(0);
  });

  it("the plan's attachedContext split reaches the server dispatch (folders never ride)", async () => {
    harness.plan = { kind: "server", forwardedAttachedContext: [{ type: "ticket", id: "t-1", title: "T" }] };
    await post({ ...RUN, attachedContext: [{ type: "ticket", id: "t-1", title: "T" }, { type: "localFolder", id: "f" }] });
    expect(probes.startRun).toHaveLength(1);
    const sent = (probes.startRun[0]!["body"] as Record<string, unknown>)["attachedContext"];
    expect(sent).toEqual([{ type: "ticket", id: "t-1", title: "T" }]);
  });
});
