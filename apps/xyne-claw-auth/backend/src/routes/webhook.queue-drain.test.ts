/**
 * The real queue step (webhook.ts drainNextQueued): what a message that waited behind a busy agent starts
 * with, and who hears of it when it can't start.
 */
import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  redis: new Map<string, string>(),
  queue: [] as Array<Record<string, unknown>>,
  released: 0,
  unread: 0,
  old: 0,
  findRun: vi.fn(),
  finalize: vi.fn(async () => undefined),
  posted: [] as Array<{ markdownText: string; metadata?: Record<string, any> }>,
  forwarded: [] as Array<{ url: string; body: Record<string, unknown> }>,
  drafts: [] as Array<Record<string, unknown>>,
  as: [] as unknown[],
  redisDown: false,
  waiting: [] as Array<[string, string]>,
  dispatched: [] as Array<{ body: Record<string, unknown>; who: Record<string, unknown> }>,
  startAnswer: null as null | { ok: false; status: number; error: string },
}));

vi.hoisted(async () => {
  const { randomBytes: bytes } = await import("node:crypto");
  process.env["ENCRYPTION_KEY"] ||= bytes(32).toString("hex");
});
vi.mock("../config.js", () => ({
  CONFIG: {
    internalUrl: "http://claw.invalid",
    selfUrl: "https://auth.example.internal",
    xyneClawUrl: "http://claw.local",
    spacesAppUrl: "https://spaces.example.internal",
    spacesInternalUrl: "http://spaces.example.internal",
    frontendUrl: "https://auth.example.internal/",
    encryptionKey: randomBytes(16).toString("hex"),
    actionSigningKey: randomBytes(32),
    sessionSigningKey: randomBytes(32),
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
      get: async (k: string) => (m.redisDown ? Promise.reject(new Error("redis down")) : m.redis.get(k) ?? null),
      set: async (k: string, v: string, ..._rest: unknown[]) => {
        if (m.redisDown) throw new Error("redis down");
        m.redis.set(k, v);
        return "OK";
      },
      del: async (k: string) => (m.redis.delete(k), 1),
      eval: async () => m.waiting.shift() ?? null,
      smembers: async () => ["org-1:helper"],
      zrange: async () => [],
      zrem: async () => 1,
      zcard: async () => 0,
      llen: async () => m.waiting.length,
      srem: async () => 1,
    }),
  },
}));
vi.mock("../db.js", () => ({
  prisma: {
    agentRun: {
      findUnique: m.findRun,
      update: vi.fn(async () => ({})),
    },
    user: { findUnique: vi.fn(async () => ({ orgId: "org-1" })) },
    agent: { findUnique: vi.fn(async () => ({ id: "ag-1", orgId: "org-1", slug: "helper", spacesAppId: "app-1", spacesAppUserId: "bot-1", config: {} })) },
  },
}));
vi.mock("@prisma/client", () => ({ Prisma: { JsonNull: Symbol("JsonNull"), defineExtension: (x: unknown) => x }, PrismaClient: class MockPrismaClient {} }));
vi.mock("../repositories/index.js", () => ({
  agentRepository: {
    findBySlug: vi.fn(async (slug: string, orgId: string) => ({ id: "ag-desk", slug, orgId, name: "Desk", enabled: true, config: {}, spacesAppId: null })),
  },
  userRepository: {},
  userAgentConfigRepository: {},
  agentShareRepository: {},
  agentRunRepository: { finalize: m.finalize, startedByPerson: vi.fn(async () => true), findBySessionId: async () => null },
  chatMessageRepository: { latestMessageId: async () => null, create: async () => ({}) },
  activeGoalRepository: { findActiveByConversation: async () => null },
  experimentRepository: {},
  agentRequestRepository: {},
}));
vi.mock("../lib/users-jit.js", () => ({ orgIdForSpacesUser: vi.fn(async () => null), ensureUserExists: vi.fn(async () => null), userIdAliasesFor: vi.fn(async (id: string) => [id]) }));
vi.mock("../lib/spaces-bot.js", () => ({ botUserIdFor: vi.fn(async () => "bot-1"), botBearer: vi.fn(), spacesBotUrl: (p: string) => `http://spaces.invalid${p}` }));
vi.mock("../lib/agent-provider-config.js", () => ({ resolveAgentProviderConfigs: vi.fn(async () => ({ providerConfigs: {}, providerOrder: [], parent: undefined })) }));
vi.mock("../lib/fast-mode.js", () => ({ resolveFastMode: vi.fn(async () => false) }));
vi.mock("../lib/automation-step-dedup.js", () => ({ claimAutomationStep: vi.fn(async () => ({ kind: "run" })) }));
// What the run start is asked for, and as whom.
vi.mock("../lib/run-control.js", () => ({
  runFor: vi.fn(async (body: Record<string, unknown>, who: Record<string, unknown>) => {
    m.dispatched.push({ body, who });
    m.as.push(currentPrincipal());
    const answer = m.startAnswer;
    m.startAnswer = null;
    return answer ?? { ok: true, sessionId: String(body["sessionId"] ?? "sess-new") };
  }),
}));
vi.mock("../lib/message-queue.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  dequeueMessage: vi.fn(async (_c: string, _a: string, _t: unknown, unread?: () => void) => {
    for (; m.unread > 0; m.unread--) unread?.();
    return m.queue.shift() ?? null;
  }),
  dropOldQueue: vi.fn(async () => m.old),
  enqueueMessage: vi.fn(async (msg: Record<string, unknown>) => (m.queue.push(msg), { enqueued: true, deduped: false, full: false, position: 1 })),
  releaseSlot: vi.fn(async () => void m.released++),
  refreshSlot: vi.fn(async () => undefined),
  queueDepth: vi.fn(async () => m.queue.length),
}));
vi.mock("../lib/queue-notice.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  refreshQueueNotice: vi.fn(async () => undefined),
  queueNoticeTargetFor: vi.fn(async () => null),
}));
vi.mock("../queue/run-recovery-worker.js", async (importOriginal) => ({ ...(await importOriginal<object>()), registerRunRecovery: vi.fn(async () => undefined) }));
vi.mock("../lib/data-plane.js", async (importOriginal) => ({ ...(await importOriginal<object>()), hasPasskey: vi.fn(async () => true) }));
vi.mock("../surfaces/spaces/post-message.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  postAgentMessage: vi.fn(async (_agent: unknown, msg: { markdownText: string }) => (m.posted.push(msg), { messageId: "m-1" })),
}));
vi.mock("../lib/safe-fetch.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callbackFetch: vi.fn(async (url: string, init: { body: string }) => {
    m.forwarded.push({ url, body: JSON.parse(init.body) as Record<string, unknown> });
    return new Response("{}", { status: 200 });
  }),
  internalFetch: vi.fn(async (url: string, init: { body: string }) => {
    if (!url.endsWith("/api/internal/twin-reply-draft")) throw new Error(`no answer for ${url}`);
    m.drafts.push(JSON.parse(init.body) as Record<string, unknown>);
    return new Response("{}", { status: 200 });
  }),
}));
vi.mock("../lib/service-assertion.js", async (importOriginal) => ({ ...(await importOriginal<object>()), serviceAuthHeaders: () => ({}) }));
vi.mock("./servers.js", () => ({ isVisibleToUser: vi.fn(() => true), parseConnectorMeta: vi.fn(() => ({})) }));
vi.mock("./tools.js", () => ({ buildAvailableToolsCatalog: vi.fn(() => ({})) }));
vi.mock("../services/storageService.js", () => ({ gcsService: {} }));


const { drainNextQueued, freeConversationOf, handleRunResult, isSendersMessage } = await import("./webhook.js");
const { prisma } = await import("../db.js");
const { drainAgentRunQueues } = await import("../lib/agent-run-queue.js");
const { currentPrincipal, runAs } = await import("../acl/principal.js");
const { agentRunConversationId } = await import("../lib/agent-owned-run.js");

const { readNote, signNote } = await import("../lib/session-note.js");
const read = (key: string) => readNote<any>(key, m.redis.get(key))!;

const THREAD = "cthread100000000000000000";
const CALLBACK = "http://spaces.example.internal/api/internal/automations/claw-callback/ex-1/step";
const mention = (over: Record<string, unknown> = {}) => ({
  eventId: "msg-1", conversationId: THREAD, channelId: "chan", userId: "user-b", agentSlug: "helper", orgId: "org-1", workspaceId: "ws-1",
  task: "go", eventType: "APP_MENTIONED", ts: 1, runApproval: "dev.p.s", spacesAgent: "spaces-says-helper", spacesUserId: "spaces-b", ...over,
});
const automation = (over: Record<string, unknown> = {}) => ({
  eventId: "auto-1", conversationId: THREAD, channelId: "chan", userId: "agent", agentSlug: "helper", orgId: "org-1", workspaceId: "ws-1",
  task: "⟦ref:r_000000000000000000000002⟧", eventType: "automation", ts: 1, resultForwardUrl: CALLBACK,
  runConversationId: agentRunConversationId("auto-sess"), ...over,
});
/** As the finishing run's callback does it: inside another person's run. */
const drain = () =>
  runAs({ kind: "run", userId: "user-a", ids: ["user-a"], orgId: "org-1", sessionId: "s-a", agentSlug: "helper" }, () => drainNextQueued(THREAD, "helper"));

beforeEach(() => {
  m.finalize.mockClear();
  m.findRun.mockReset();
  Object.assign(m, { redis: new Map(), queue: [], unread: 0, old: 0, released: 0, posted: [], forwarded: [], drafts: [], waiting: [], dispatched: [], as: [], startAnswer: null });
  // The started run, whose marker the session keeps as its task.
  m.redis.set("sealed:claw:data-plane-run:sess-new", signNote("sealed:claw:data-plane-run:sess-new", { runId: "run_1", task: { ref: "r_000000000000000000000001", facts: { chars: 1, tokens: 1, empty: false } } }));
});

const DONE = { sessionId: "s-a", status: "completed" as const, result: "the answer" };
const STORED = { ...DONE, result: "⟦ref:r_000000000000000000000004⟧" };
const finish = (more: Pick<import("./webhook.js").RunResultPayload, "twinDelivery"> = {}) => runAs(
  { kind: "run", userId: "user-a", ids: ["user-a"], orgId: "org-1", sessionId: "s-a", agentSlug: "helper" },
  () => handleRunResult({ ...STORED, ...more }, { ...DONE, ...more }),
);
const session = {
  mentionedUserId: "user-a", senderName: "Alice", channelId: "room", channelName: "Room",
  task: "⟦ref:r_000000000000000000000003⟧", bot: { clawAgentId: "agent" }, spacesAppId: "", spacesAppUserId: "",
  agentSlug: "helper", agentOrgId: "org-1", conversationId: THREAD, senderId: "user-a", responseMode: "conversation" as const,
};

const { getSession, setSession, resolveSessionContext, convKey } = await import("../lib/session-context.js");
const index = convKey(THREAD, "helper");
const row = { conversationId: THREAD, userId: "user-a", orgId: "org-1", agentSlug: "helper", task: session.task };

it("backfills a refire from the conversation for the same person's run", async () => {
  const prior = { ...session, planMessageId: "plan", resultForwardUrl: "https://example.org/result" };
  await setSession("original", prior);
  m.findRun.mockResolvedValue(row);
  expect(await resolveSessionContext("s-a", THREAD, "helper")).toEqual(prior);
  expect(await getSession("s-a")).toEqual(prior);
  expect(await resolveSessionContext("missing", "other", "helper")).toBeNull();
});

it.each(["automation", "proactivity"] as const)("forwards the stored %s result", async (triggerSource) => {
  await setSession("s-a", {
    ...session, triggerSource, resultForwardUrl: CALLBACK,
    suppressThreadReply: triggerSource === "proactivity",
  });
  await finish();
  expect(m.forwarded).toEqual([{ url: CALLBACK, body: expect.objectContaining({ status: "completed", result: expect.stringContaining(DONE.result) }) }]);
});

it("drains the run queue on a Redis read error", async () => {
  m.redisDown = true;
  m.findRun.mockResolvedValueOnce(row);
  try {
    await expect(finish()).rejects.toThrow("redis down");
    expect(m.released).toBe(1);
  } finally {
    m.redisDown = false;
  }
});

it.each([["mentioned", "s-other", "user-a"], ["written to", "s-a", undefined]])("a twin that was %s goes on with its own queue when its context can't be read", async (_how, holder, scope) => {
  const queue = await import("../lib/message-queue.js");
  vi.spyOn(await import("./webhook-acl.js"), "resolveResultContext").mockRejectedValueOnce(new Error("redis down"));
  const held = `sealed:claw:busymeta:${THREAD}:digital-twin`;
  m.redis.set(held, signNote(held, { userId: "user-a", sessionId: holder }));
  m.findRun.mockResolvedValueOnce({ ...row, agentSlug: "digital-twin" });
  await expect(finish()).rejects.toThrow("redis down");
  expect(vi.mocked(queue.dequeueMessage).mock.lastCall?.slice(0, 3)).toEqual([THREAD, "digital-twin", scope]);
});

it("drains the run queue when the agent's org can't be looked up", async () => {
  const { agentOrgId: _org, ...withoutOrg } = session;
  await setSession("s-a", { ...withoutOrg, agentId: "ag-1" });
  const { prisma } = await import("../db.js");
  vi.mocked(prisma.agent.findUnique).mockRejectedValueOnce(new Error("db down"));
  m.queue = [mention()];
  await expect(finish()).rejects.toThrow("db down");
  expect(m.dispatched).toHaveLength(1);
});

it("a twin run without its context leaves a draft for its owner only, and drains their queue", async () => {
  const { dequeueMessage } = await import("../lib/message-queue.js");
  m.findRun.mockResolvedValue({ ...row, agentSlug: "digital-twin" });
  m.queue = [mention()];
  await finish({ twinDelivery: { action: "reply", message: "on it" } });
  expect(vi.mocked(dequeueMessage).mock.lastCall?.slice(0, 3)).toEqual([THREAD, "digital-twin", "user-a"]);
  expect(m.dispatched).toHaveLength(1);
  expect(m.posted).toEqual([]);
  expect(m.forwarded).toEqual([]);
  expect(m.drafts).toEqual([expect.objectContaining({ ownerUserId: "user-a", mentionedUserId: "user-a", conversationId: THREAD, message: "on it" })]);
  // The row doesn't say who asked.
  expect(m.drafts[0]).not.toHaveProperty("senderId");
});

it("settles and drains a matching result", async () => {
  await setSession("s-a", session);
  m.queue = [mention()];
  await finish();
  expect(m.finalize).toHaveBeenCalledWith("s-a", expect.objectContaining({ status: "completed", result: STORED.result }));
  expect(m.dispatched).toHaveLength(1);
});

describe("a mention that waited", () => {
  it("starts as its sender, in its workspace, with the approval and Spaces' word for which agent it names", async () => {
    m.queue = [mention()];
    await drain();
    expect(m.as).toEqual([expect.objectContaining({ kind: "user", userId: "user-b" })]);
    expect(m.dispatched[0]!.body).toMatchObject({ conversationId: THREAD, workspaceId: "ws-1" });
    expect(m.dispatched[0]!.who["browser"]).toEqual({ deviceSignature: "dev.p.s", signed: { message: "msg-1", spacesAgent: "spaces-says-helper" } });
    expect(m.released).toBe(0);
    // Redis keeps the run's marker for the task, never a text.
    expect((await getSession("sess-new"))?.task).toBe("⟦ref:r_000000000000000000000001⟧");
  });

  it("asks its sender to approve it again when the approval ran out, and starts the next one", async () => {
    m.queue = [mention({ alreadyPersisted: true }), mention({ eventId: "msg-2", userId: "user-c" })];
    m.startAnswer = { ok: false, status: 403, error: "approval-required" };
    await drain();
    expect(m.posted).toHaveLength(1);
    expect(m.posted[0]!.metadata!["clawApproval"]).toMatchObject({ userId: "spaces-b", messageId: "msg-1", agent: "app-1", passkey: true });
    const kept = read(`sealed:approval-retry:${m.posted[0]!.metadata!["clawApproval"].retryToken}`);
    expect(kept.retry).toMatchObject({ userId: "user-b", message: "msg-1", workspaceId: "ws-1", alreadyPersisted: true });
    expect(m.dispatched.map((d) => d.body["userId"])).toEqual(["user-b", "user-c"]);
    expect(m.released).toBe(0);
  });

  it("plans first when it was queued so, also once approved again", async () => {
    m.queue = [mention({ mode: "plan" }), mention()];
    m.startAnswer = { ok: false, status: 403, error: "approval-required" };
    await drain();
    expect(m.dispatched.map((d) => d.body["mode"])).toEqual(["plan", undefined]);
    const kept = read(`sealed:approval-retry:${m.posted[0]!.metadata!["clawApproval"].retryToken}`);
    expect([kept.retry.mode, kept.context.mode]).toEqual(["plan", "plan"]);
  });

  it("keeps its recordings in its session, and for the run its sender approves again", async () => {
    const recordingRefs = [{ attachmentId: "att-1", fileName: "demo.mp4", mimeType: "video/mp4", fileSize: 10 }];
    m.queue = [mention({ recordingRefs })];
    await drain();
    expect(m.dispatched[0]!.body["recordingRefs"]).toEqual(recordingRefs);
    expect(read("sealed:session:sess-new").recordingRefs).toEqual(recordingRefs);
    // Its session was in use: it waits again.
    const locked = { sessionId: "sess-new", conversationId: THREAD, agentSlug: "helper", status: "failed" as const, error: "session_locked" };
    await handleRunResult(locked, { ...locked });
    expect(m.queue).toEqual([expect.objectContaining({ eventId: "lock:sess-new", recordingRefs })]);
    m.queue = [mention({ recordingRefs })];
    m.startAnswer = { ok: false, status: 403, error: "approval-required" };
    await drain();
    const kept = read(`sealed:approval-retry:${m.posted[0]!.metadata!["clawApproval"].retryToken}`);
    expect(kept.retry.recordingRefs).toEqual(recordingRefs);
  });

  it("keeps its tool limit when it waits again, and for the run its sender approves again", async () => {
    const runToolLimit = { subagents: [], direct: [], custom: ["web-search"], callableAgents: [], skills: [], collections: [], allKnowledge: false };
    m.queue = [mention({ runToolLimit })];
    await drain();
    expect(m.dispatched[0]!.body["agentConfig"]).toEqual({ runToolLimit });
    expect(read("sealed:session:sess-new").runToolLimit).toEqual(runToolLimit);
    // Its session was in use: it waits again, still limited.
    const locked = { sessionId: "sess-new", conversationId: THREAD, agentSlug: "helper", status: "failed" as const, error: "session_locked" };
    await handleRunResult(locked, { ...locked });
    expect(m.queue).toEqual([expect.objectContaining({ eventId: "lock:sess-new", runToolLimit })]);
    m.queue = [mention({ runToolLimit })];
    m.startAnswer = { ok: false, status: 403, error: "approval-required" };
    await drain();
    const kept = read(`sealed:approval-retry:${m.posted[0]!.metadata!["clawApproval"].retryToken}`);
    expect(kept.retry.runToolLimit).toEqual(runToolLimit);
  });

  it("starts as the sender's own message only when it was queued as one", async () => {
    m.queue = [mention({ startedByPerson: true })];
    await drain();
    m.queue = [mention({ dispatchPayload: { userId: "user-b", startedByPerson: true } })];
    await drain();
    expect(m.dispatched.map((d) => d.who["startedByPerson"])).toEqual([true, undefined]);
  });

  it.each([true, undefined])("replays a stored request with the queue's own word for it (%s)", async (startedByPerson) => {
    m.queue = [mention({ startedByPerson, dispatchPayload: { userId: "user-b", task: "go", startedByPerson: true }, sessionContext: { conversationId: THREAD, agentSlug: "helper" } })];
    await drain();
    expect(m.dispatched[0]!.who["startedByPerson"]).toBe(startedByPerson);
  });

  it("is dropped when its sender is no longer in the org, and the next one starts", async () => {
    m.queue = [mention(), mention({ eventId: "msg-2", userId: "user-c" })];
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(null);
    await drain();
    expect(m.dispatched.map((d) => d.body["userId"])).toEqual(["user-c"]);
    expect(m.released).toBe(0);
  });

  it("offers no approval button for a card's click, which can't be approved from the thread", async () => {
    m.queue = [mention({ runCard: { action: "a", values: {} } })];
    m.startAnswer = { ok: false, status: 403, error: "approval-required" };
    await drain();
    expect(m.posted).toEqual([]);
    expect(m.released).toBe(1);
  });
});

describe("messages dropped unread", () => {
  const target = { conversationId: THREAD, agentSlug: "helper", channelId: "ch-1", orgId: "org-1", spacesAppUserId: "bot-1", bot: { clawAgentId: "agent-1", workspaceId: "ws-1" } };

  it("are told to the thread when nothing else waits, and when a message follows", async () => {
    m.old = 2;
    await runAs({ kind: "service", ids: [], purpose: "run-lookup" } as never, () => drainNextQueued(THREAD, "helper", undefined, undefined, target));
    expect(m.posted).toHaveLength(1);
    expect(m.released).toBe(1);
    Object.assign(m, { old: 0, unread: 1, queue: [mention()], posted: [] });
    await runAs({ kind: "service", ids: [], purpose: "run-lookup" } as never, () => drainNextQueued(THREAD, "helper", undefined, undefined, target));
    expect(m.posted).toHaveLength(1);
    expect(m.dispatched).toHaveLength(1);
  });
});

describe("an automation that waited for the agent's other runs", () => {
  it("tells its caller when it can't start", async () => {
    m.startAnswer = { ok: false, status: 403, error: "refused" };
    const waiting = {
      sessionId: "auto-sess", agentSlug: "helper", orgId: "org-1", enqueuedAt: 1, attempts: 0,
      body: { sessionId: "auto-sess", runAs: "agent", task: "⟦ref:r_000000000000000000000002⟧", workspaceId: "ws-1", callbackUrl: CALLBACK, clawRunAgent: "spaces-note" },
    };
    // Only an entry kept under its own session is started or reported.
    const entry = signNote("sealed:claw:agent-runq:payloads:org-1:helper:auto-sess", waiting);
    m.waiting = [["auto-sess", JSON.stringify({ ...waiting, body: { ...waiting.body, callbackUrl: `${CALLBACK}-plain` } })], ["other-sess", entry], ["auto-sess", entry]];
    await drainAgentRunQueues();
    await vi.waitFor(() => expect(m.forwarded).toEqual([{ url: CALLBACK, body: expect.objectContaining({ status: "failed", error: "refused" }) }]));
  });
});

describe("an agent's own automation that waited", () => {
  it("starts as the agent, in the conversation its text is sealed in and its workspace", async () => {
    m.queue = [automation()];
    await drain();
    expect(m.as).toEqual([expect.objectContaining({ kind: "run", userId: "agent", agentSlug: "helper", workspaceId: "ws-1" })]);
    expect(m.dispatched[0]!.body).toMatchObject({ conversationId: agentRunConversationId("auto-sess"), task: "⟦ref:r_000000000000000000000002⟧", workspaceId: "ws-1", eventType: "automation" });
  });

  it("starts with Spaces' note for it, kept for a retry", async () => {
    m.queue = [automation({ spacesAgent: "spaces-note" })];
    await drain();
    expect(m.dispatched[0]!.who).toMatchObject({ userId: "agent", spacesAgent: "spaces-note" });
    expect(m.dispatched[0]!.who).not.toHaveProperty("browser");
    expect((await getSession("sess-new"))?.spacesAgent).toBe("spaces-note");
  });

  it("is told to its workflow as failed, not started in the thread, when it names no conversation of its own", async () => {
    m.queue = [automation({ runConversationId: undefined })];
    await drain();
    expect(m.dispatched).toEqual([]);
    expect(m.forwarded).toEqual([{ url: CALLBACK, body: expect.objectContaining({ status: "failed" }) }]);
  });

  it("tells its workflow when it can't start", async () => {
    m.queue = [automation()];
    m.startAnswer = { ok: false, status: 503, error: "no capacity" };
    await drain();
    expect(m.forwarded).toEqual([{ url: CALLBACK, body: expect.objectContaining({ status: "failed", error: expect.stringContaining("no capacity") }) }]);
    expect(m.released).toBe(1);
  });
});

describe("isSendersMessage", () => {
  it.each([
    ["APP_MENTIONED", {}, true],
    ["DIRECT_MESSAGE", {}, true],
    ["USER_MENTIONED", {}, false],
    ["automation", {}, false],
    ["APP_MENTIONED", { metadata: { resultForwardUrl: "http://spaces.example.internal/draft" } }, false],
  ])("%s with %j: %s", (eventType, payload, own) => {
    expect(isSendersMessage({ eventType, payload })).toBe(own);
  });
});

describe("a former member's run the runtime no longer knows", () => {
  const free = () => runAs({ kind: "user", userId: "user-a", ids: ["user-a"], orgId: "org-1" }, () =>
    freeConversationOf({ sessionId: "s-a", agentSlug: "helper", conversationId: THREAD }, async () => true));
  const holds = (owner: object) => {
    const key = `sealed:claw:busymeta:${THREAD}:helper`;
    m.redis.set(key, signNote(key, owner));
  };

  const running = (userId: string, status = "running") => m.findRun.mockResolvedValue({ ...row, userId, status });

  it.each([
    ["it holds itself", { userId: "user-a", sessionId: "s-a" }, () => running("user-a")],
    ["a retry of it holds under its first session", { userId: "user-a", sessionId: "s-first-try" }, () => running("user-a", "failed")],
    ["another person's ended run is still named on", { userId: "user-b", sessionId: "s-b" }, () => running("user-b", "completed")],
  ])("leaves the conversation %s to the next queued message", async (_name, owner, rows) => {
    rows();
    holds(owner);
    m.queue.push(mention());
    await free();
    expect(m.dispatched).toHaveLength(1);
  });

  it("does not touch a conversation another person's run holds now, whoever took it first", async () => {
    running("user-b");
    for (const userId of ["user-a", "user-b"]) {
      holds({ userId, sessionId: "s-b" });
      m.queue = [mention()];
      await free();
      expect(m.dispatched).toEqual([]);
      expect(m.queue).toHaveLength(1);
    }
  });
});
