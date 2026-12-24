/**
 * The real result step (webhook.ts handleRunResult): a run that continues a person's run (a goal's
 * next turn, an auto-approved plan, the next agent of a chain, a retry, a message put back in the
 * queue) uses Spaces with that person's access.
 */
import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  redis: new Map<string, string>(),
  dispatched: [] as Array<{ body: Record<string, unknown>; who: Record<string, unknown> }>,
  queued: [] as Array<Record<string, unknown>>,
  retries: [] as Array<{ redispatch: Record<string, unknown> }>,
  goal: null as null | Record<string, unknown>,
  workflow: null as null | Record<string, unknown>,
  agentConfig: {} as Record<string, unknown>,
}));
/** A repository with nothing saved: its lists are empty and its lookups find nothing. */
const noRows = vi.hoisted(() => new Proxy({}, { get: (_t, name) => async () => (/^(list|findMany|findAll)/.test(String(name)) ? [] : null) }));

vi.hoisted(async () => {
  const { randomBytes: bytes } = await import("node:crypto");
  process.env["ENCRYPTION_KEY"] ||= bytes(32).toString("hex");
});
vi.mock("../config.js", () => ({
  CONFIG: {
    internalUrl: "http://claw.invalid",
    selfUrl: "https://auth.example.internal",
    frontendUrl: "https://auth.example.internal/",
    spacesAppUrl: "https://spaces.example.internal",
    encryptionKey: randomBytes(16).toString("hex"),
    actionSigningKey: randomBytes(32),
    sessionSigningKey: randomBytes(32).toString("hex"),
    spacesDelegationPublicKeys: {},
    runRecoveryMaxRetries: 0,
  },
}));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
  createTraceId: () => "trace",
}));
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      get: async (k: string) => m.redis.get(k) ?? null,
      set: async (k: string, v: string) => (m.redis.set(k, v), "OK"),
      del: async (k: string) => (m.redis.delete(k), 1),
      eval: async () => null,
      zrem: async () => 0,
    }),
  },
}));
// No rows: an agent with nothing configured beyond its row.
vi.mock("../db.js", () => {
  const table = { findUnique: async () => null, findFirst: async () => null, findMany: async () => [], update: async () => ({}), upsert: async () => ({}), create: async () => ({}) };
  return { prisma: new Proxy({}, { get: () => table }) };
});
vi.mock("@prisma/client", () => ({ Prisma: { JsonNull: Symbol("JsonNull"), defineExtension: (x: unknown) => x }, PrismaClient: class MockPrismaClient {} }));
vi.mock("../repositories/index.js", async (importOriginal) => ({
  ...Object.fromEntries(Object.keys(await importOriginal<object>()).map((name) => [name, noRows])),
  agentRepository: { findBySlug: vi.fn(async (slug: string) => ({ id: `ag-${slug}`, orgId: "org-1", slug, name: slug, enabled: true, config: m.agentConfig, spacesAppId: `app-${slug}`, skills: [] })) },
  agentChainWorkflowRepository: { findActiveWorkflowForChannel: vi.fn(async () => m.workflow) },
  agentRunRepository: { finalize: vi.fn(async () => undefined), findBySessionId: vi.fn(async () => null), listByConversation: vi.fn(async () => []) },
  chatMessageRepository: { latestMessageId: vi.fn(async () => null), create: vi.fn(async () => ({ id: "row-1" })) },
}));
vi.mock("../lib/users-jit.js", () => ({
  orgIdForSpacesUser: vi.fn(async () => null),
  ensureUserExists: vi.fn(async () => null),
  userIdAliasesFor: vi.fn(async (id: string) => [id]),
  resolveClawUserIdForSpacesIdentity: vi.fn(async (id: string) => id),
}));
vi.mock("../lib/spaces-bot.js", () => ({
  botUserIdFor: vi.fn(async () => "bot-1"),
  botBearer: vi.fn(async () => ""),
  getAgentBotAuth: vi.fn(async () => null),
  spacesBotUrl: (p: string) => `http://spaces.invalid${p}`,
}));
vi.mock("../lib/agent-provider-config.js", () => ({ resolveAgentProviderConfigs: vi.fn(async () => ({ providerConfigs: {}, providerOrder: [], parent: undefined })) }));
vi.mock("../lib/fast-mode.js", () => ({ resolveFastMode: vi.fn(async () => false) }));
// What each run start is asked for, and as whom.
vi.mock("../lib/run-control.js", () => ({
  runFor: vi.fn(async (body: Record<string, unknown>, who: Record<string, unknown>) => (m.dispatched.push({ body, who }), { ok: true, sessionId: "sess-next" })),
}));
vi.mock("../services/goalRelooper.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  recordTurnAndDecide: vi.fn(async () => m.goal ?? { kind: "no-goal" }),
}));
vi.mock("../queue/provider-retry-worker.js", () => ({ scheduleProviderRetry: vi.fn(async (job: { redispatch: Record<string, unknown> }) => void m.retries.push(job)) }));
// These runs have no recovery state.
vi.mock("../queue/run-recovery-worker.js", () => ({
  classifyRunRecoveryCallback: vi.fn(async () => "untracked"),
  handleRunCompletion: vi.fn(async () => null),
  registerRunRecovery: vi.fn(async () => undefined),
  getRecoveryContextForSession: vi.fn(async () => null),
}));
vi.mock("../loop-graph/specs/experiment.js", () => ({ continueExperimentAfterResult: vi.fn(async () => false) }));
vi.mock("../lib/agent-run-queue.js", () => ({ setAutomationRunDispatcher: vi.fn(), scheduleAgentRunQueueDrain: vi.fn() }));
vi.mock("../lib/message-queue.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  enqueueMessage: vi.fn(async (msg: Record<string, unknown>) => (m.queued.push(msg), { enqueued: true, position: 1, deduped: false, full: false })),
  releaseSlot: vi.fn(async () => undefined),
  dequeueMessage: vi.fn(async () => null),
  queueDepth: vi.fn(async () => 0),
}));
vi.mock("../lib/data-plane.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  dataPlaneRunFor: vi.fn(async () => undefined),
  // What the data plane keeps of these runs: a marker for the task.
  runInputMarkers: vi.fn(async () => ({ task: "⟦ref:r_000000000000000000000001⟧" })),
}));
vi.mock("../surfaces/spaces/client.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  spacesBot: vi.fn(async () => ({ messageId: "card-1" })),
  emitAgentWorkingSignal: vi.fn(async () => undefined),
}));
vi.mock("../surfaces/spaces/post-message.js", async (importOriginal) => ({ ...(await importOriginal<object>()), postAgentMessage: vi.fn(async () => ({ messageId: "m-1" })) }));
vi.mock("./servers.js", () => ({ isVisibleToUser: vi.fn(() => true), parseConnectorMeta: vi.fn(() => ({})) }));
vi.mock("./tools.js", () => ({ buildAvailableToolsCatalog: vi.fn(() => ({})) }));
vi.mock("../services/storageService.js", () => ({ gcsService: {} }));

const { handleRunResult, setSession } = await import("./webhook.js");

type Result = Parameters<typeof handleRunResult>[0];
const RUN = "sess-1";
/** `RUN` ends with `result`; what it was started with is `ctx`. */
async function finish(result: Record<string, unknown>, ctx: Record<string, unknown> = {}): Promise<void> {
  await setSession(RUN, {
    mentionedUserId: "bot-1", senderId: "user-b", senderName: "B", channelId: "chan", channelName: "chan", conversationId: "cthread100000000000000000",
    task: "go", agentId: "ag-helper", agentOrgId: "org-1", agentSlug: "helper", responseMode: "conversation", workspaceId: "ws-1",
    bot: { clawAgentId: "ag-helper", workspaceId: "ws-1" }, spacesAppId: "app-helper", spacesAppUserId: "bot-1", ...ctx,
  } as Parameters<typeof setSession>[1]);
  const payload = { sessionId: RUN, status: "completed", ...result } as Result;
  await handleRunResult(payload, payload);
}

beforeEach(() => {
  Object.assign(m, { redis: new Map(), dispatched: [], queued: [], retries: [], goal: null, workflow: null, agentConfig: {} });
});

describe("a run that follows a person's run", () => {
  // Nothing recorded for their run is left: it still never becomes the agent's own access.
  const theirs = { person: { from: RUN, only: true } };

  it("as its goal's next turn has their access", async () => {
    m.goal = { kind: "continue", nextTurn: { turn: 2 }, replyToUser: "Turn 2", runPayload: { userId: "user-b", orgId: "org-1", agentSlug: "helper" } };
    await finish({ result: "done so far" });
    expect(m.dispatched).toEqual([{ body: expect.objectContaining({ task: "/goal 2" }), who: expect.objectContaining(theirs) }]);
  });

  it("as its auto-approved plan has their access", async () => {
    await finish({ result: "", pendingPlan: { title: "P", trivial: true, todos: [{ id: "t1", title: "Step" }] } }, { mode: "plan" });
    expect(m.dispatched).toEqual([{ body: expect.objectContaining({ planContinuation: true }), who: expect.objectContaining(theirs) }]);
  });

  it("as the next agent of its chain has their access", async () => {
    m.workflow = {
      workflowId: "wf-1",
      workflow: { definition: { nodes: [{ id: "n1", agentSlug: "helper" }, { id: "n2", agentSlug: "reviewer" }], edges: [{ id: "e1", fromNodeId: "n1", toNodeId: "n2", mode: "always" }] } },
    };
    await finish({ result: "answer" });
    expect(m.dispatched).toEqual([{ body: expect.objectContaining({ agentSlug: "reviewer" }), who: expect.objectContaining(theirs) }]);
  });

  it("as the agent its chain calls when it fails has their access", async () => {
    m.agentConfig = { chain: { onFailure: { triggerAgent: "fixer" } } };
    await finish({ status: "failed", error: "broken" });
    expect(m.dispatched).toEqual([{ body: expect.objectContaining({ agentSlug: "fixer" }), who: expect.objectContaining(theirs) }]);
  });
});

it("a run that follows an agent's own run keeps the agent's access", async () => {
  m.goal = { kind: "continue", nextTurn: { turn: 2 }, replyToUser: "Turn 2", runPayload: { userId: "user-b", orgId: "org-1", agentSlug: "helper" } };
  await finish({ result: "done so far" }, { senderId: "agent" });
  expect(m.dispatched[0]?.who).toMatchObject({ person: { from: RUN, only: false } });
});

describe.each([["a person's run", true], ["an agent's own run", false]])("%s that couldn't finish", (_whose, person) => {
  const personFrom = (kept: Record<string, unknown> | undefined) => kept?.["personFrom"];
  const ctx = person ? {} : { senderId: "agent" };

  it("because the model was busy is tried again with the same access", async () => {
    await finish({ status: "failed", error: "429 too many requests" }, ctx);
    expect(m.retries).toHaveLength(1);
    expect(personFrom(m.retries[0]!.redispatch)).toBe(person ? RUN : undefined);
  });

  it("because the conversation was busy waits in the queue with the same access", async () => {
    await finish({ status: "failed", error: "session_locked" }, ctx);
    expect(m.queued).toHaveLength(1);
    expect(personFrom(m.queued[0])).toBe(person ? RUN : undefined);
  });
});
