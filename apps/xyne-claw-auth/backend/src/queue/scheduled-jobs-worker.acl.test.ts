import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The scheduler fires a job as its owner: it reads the due row as the scheduler service only to
 * learn whose it is, then everything else (the job row, its run and its chat message) runs under
 * the owner's principal, the row's own user and org, never the queue payload's.
 */

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, any>>>,
  processor: undefined as undefined | ((job: unknown, token?: string) => Promise<void>),
  seen: [] as Array<{ what: string; principal: unknown }>,
  dispatched: [] as Array<Record<string, unknown>>,
}));

vi.mock("bullmq", () => ({
  Worker: class {
    constructor(_name: string, fn: (job: unknown, token?: string) => Promise<void>) { state.processor = fn; }
    on() { return this; }
  },
  DelayedError: class extends Error {},
  UnrecoverableError: class extends Error {},
}));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({}) } }));
vi.mock("../config.js", () => ({ CONFIG: { internalUrl: "http://auth", runRecoveryMaxRetries: 0, runRecoveryTimeoutMs: 0, runRecoveryBackoffMs: 0 } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../lib/users-jit.js", () => ({
  ensureUserExists: vi.fn(async () => undefined),
  resolveCanonicalUserIdOrSelf: vi.fn(async (id: string) => id),
  userIdAliasesFor: vi.fn(async (id: string) => [id]),
}));
vi.mock("../lib/agent-provider-config.js", () => ({ resolveAgentProviderConfigs: vi.fn(async () => ({ providerConfigs: {}, providerOrder: [], parent: undefined })) }));
vi.mock("../lib/fast-mode.js", () => ({ resolveFastMode: vi.fn(async () => false) }));
vi.mock("./run-recovery-worker.js", () => ({ registerRunRecovery: vi.fn(async () => undefined) }));
vi.mock("../lib/agent-run-queue.js", () => ({
  admitAutomationRun: vi.fn(async () => true),
  agentRunQueueKey: () => "k",
  rebindAutomationRun: vi.fn(),
  releaseAutomationRun: vi.fn(),
  WRITE_AUTOMATION_MAX_CONCURRENT: 1,
  isWriteAutomationAgent: () => false,
}));
vi.mock("../surfaces/messaging/const.js", () => ({ WHATSAPP_REPLY_MODE: "whatsapp" }));
vi.mock("../surfaces/messaging/dispatch.js", () => ({ notificationSurfaceInstructions: () => "" }));
vi.mock("../lib/spaces-bot.js", () => ({ getAgentBotAuth: vi.fn(async () => null) }));
vi.mock("../lib/start-run.js", () => ({ JOB_APPROVAL_ENDED: "job_approval_ended" }));
vi.mock("../lib/run-control.js", () => ({
  runFor: vi.fn(async (payload: Record<string, unknown>) => { state.dispatched.push(payload); return { ok: true, sessionId: "sess-1" }; }),
}));
vi.mock("../repositories/index.js", async () => {
  const { currentPrincipal } = await import("../acl/principal.js");
  const { prisma } = await import("../db.js");
  return {
    agentRunRepository: { start: vi.fn(async () => { state.seen.push({ what: "run", principal: currentPrincipal() }); }) },
    chatMessageRepository: { create: vi.fn(async (data: Record<string, unknown>) => prisma.chatMessage.create({ data: data as never })) },
  };
});
vi.mock("../db.js", async () => {
  const { memoryDb } = await import("../acl/memory-db.testkit.js");
  const db = memoryDb(new Proxy({}, {
    get: (_t, model: string) => state.tables[model],
    set: (_t, model: string, rows) => { state.tables[model] = rows; return true; },
  }) as never);
  return { prisma: db.client };
});

const { initScheduledJobsWorker } = await import("./scheduled-jobs-worker.js");
initScheduledJobsWorker();

beforeEach(() => {
  state.seen = [];
  state.dispatched = [];
  state.tables = {
    Organization: [{ id: "org-1", status: "ACTIVE" }],
    OrgMember: [{ id: "m-a", userId: "user-a", orgId: "org-1", leftAt: null }],
    User: [{ id: "user-a", orgId: "org-1", name: "A" }],
    Agent: [{ id: "ag-1", slug: "helper", orgId: "org-1", config: null, spacesAppId: null, spacesAppUserId: null }],
    ScheduledJob: [{ id: "job-a", userId: "user-a", orgId: "org-1", agentSlug: "helper", task: "digest", context: null, type: "once", status: "active", runCount: 0, maxRuns: 1, replyMode: "thread", workspaceId: null }],
    ScheduledJobRun: [],
    ChatMessage: [],
  };
});

const fire = (data: Record<string, unknown>) =>
  state.processor!({ id: "bull-1", data: { scheduledJobId: "job-a", agentSlug: "helper", task: "digest", ...data } });

describe("scheduled-jobs worker", () => {
  it("runs the job as its owner, in the row's org", async () => {
    await fire({ userId: "user-a" });
    expect(state.dispatched[0]).toMatchObject({ userId: "user-a", orgId: "org-1" });
    expect(state.seen[0]!.principal).toMatchObject({ kind: "user", userId: "user-a", orgId: "org-1" });
    expect(state.tables["ChatMessage"]).toHaveLength(1);
    expect(state.tables["ChatMessage"]![0]).toMatchObject({ userId: "user-a", orgId: "org-1" });
    expect(state.tables["ScheduledJob"]![0]).toMatchObject({ status: "completed" });
  });

  it("takes the owner from the row, never from the queue payload", async () => {
    await fire({ userId: "user-b" });
    expect(state.dispatched[0]).toMatchObject({ userId: "user-a" });
    expect(state.tables["ChatMessage"]![0]).toMatchObject({ userId: "user-a" });
  });

  it("skips a job while its owner is out of the org, and fires it again once they are back", async () => {
    const [member] = state.tables["OrgMember"]!;
    member!["leftAt"] = new Date();
    await fire({ userId: "user-a" });
    expect(state.dispatched).toEqual([]);
    expect(state.tables["ScheduledJob"]![0]).toMatchObject({ status: "active", runCount: 0 });
    member!["leftAt"] = null;
    await fire({ userId: "user-a" });
    expect(state.dispatched).toHaveLength(1);
  });

  it("skips a job whose row is gone", async () => {
    state.tables["ScheduledJob"] = [];
    await fire({ userId: "user-a" });
    expect(state.dispatched).toEqual([]);
  });
});
