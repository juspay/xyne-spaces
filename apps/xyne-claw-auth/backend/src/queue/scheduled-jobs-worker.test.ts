/**
 * The scheduler's fire (scheduled-jobs-worker.ts processJob): the run's conversation is claimed for
 * the job's owner and its AgentRun row (naming the job, under the session the worker chose) is
 * written before the run is dispatched. A claim held by someone else, or a row that can't be
 * written, dispatches nothing.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  order: [] as string[],
  processor: undefined as undefined | ((job: unknown, token?: string) => Promise<void>),
  claimed: true,
  rowFails: false,
  started: [] as Array<Record<string, unknown>>,
  dispatched: [] as Array<Record<string, unknown>>,
  failed: [] as string[],
  jobRuns: [] as Array<Record<string, unknown>>,
  tasks: [] as Array<Array<string | undefined>>,
  command: undefined as string | undefined,
  messages: [] as Array<Record<string, unknown>>,
}));
const marker = `⟦ref:r_${"a".repeat(24)}⟧`;

vi.mock("bullmq", () => ({
  Worker: class {
    constructor(_name: string, processor: (job: unknown, token?: string) => Promise<void>) { m.processor = processor; }
    on() { return this; }
  },
  DelayedError: class DelayedError extends Error {},
  UnrecoverableError: class UnrecoverableError extends Error {},
}));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({}) } }));
vi.mock("../config.js", () => ({ CONFIG: { internalUrl: "http://claw.invalid", runRecoveryMaxRetries: 0 } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../db.js", () => ({
  prisma: {
    scheduledJob: {
      findUnique: vi.fn(async () => ({ id: "job-1", userId: "user-a", agentSlug: "helper", status: "active", orgId: "org-1", task: "digest", context: null, type: "cron", runCount: 0, maxRuns: null, workspaceId: "ws-1", replyMode: null })),
      update: vi.fn(async () => ({})),
    },
    scheduledJobRun: { create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => (m.jobRuns.push(data), data)) },
    agent: { findUnique: vi.fn(() => Promise.resolve(null)) },
    user: { findUnique: vi.fn(() => Promise.resolve(null)) },
  },
}));
vi.mock("../repositories/index.js", () => ({
  agentRunRepository: {
    start: vi.fn(async (input: Record<string, unknown>) => {
      m.order.push("row");
      if (m.rowFails) throw new Error("db down");
      m.started.push(input);
      return input;
    }),
    failIfRunning: vi.fn(async (sessionId: string) => (m.failed.push(sessionId), 1)),
    setTask: vi.fn(async (sessionId: string, task: string, command?: string) => (m.tasks.push([sessionId, task, ...(command ? [command] : [])]), 1)),
  },
  chatMessageRepository: { create: vi.fn(async (data: Record<string, unknown>) => (m.messages.push(data), data)) },
}));
vi.mock("../lib/users-jit.js", () => ({
  ensureUserExists: vi.fn(async () => true),
  resolveCanonicalUserIdOrSelf: vi.fn(async (id: string) => id),
  userIdAliasesFor: vi.fn(async (id: string) => [id, `spaces-${id}`]),
}));
vi.mock("../lib/agent-provider-config.js", () => ({ resolveAgentProviderConfigs: vi.fn() }));
vi.mock("../lib/fast-mode.js", () => ({ resolveFastMode: vi.fn(async () => false) }));
vi.mock("./run-recovery-worker.js", () => ({ registerRunRecovery: vi.fn(async () => undefined) }));
vi.mock("../lib/agent-run-queue.js", () => ({
  admitAutomationRun: vi.fn(async () => true),
  agentRunQueueKey: () => "org-1:helper",
  rebindAutomationRun: vi.fn(),
  releaseAutomationRun: vi.fn(),
  WRITE_AUTOMATION_MAX_CONCURRENT: 1,
  isWriteAutomationAgent: () => false,
}));
vi.mock("../surfaces/messaging/const.js", () => ({ WHATSAPP_REPLY_MODE: "whatsapp" }));
vi.mock("../surfaces/messaging/dispatch.js", () => ({ notificationSurfaceInstructions: () => "" }));
vi.mock("../lib/spaces-bot.js", () => ({ getAgentBotAuth: vi.fn(async () => null) }));
vi.mock("../lib/run-control.js", () => ({
  runFor: vi.fn(async (body: Record<string, unknown>, who: { onTask?: (marker: string, command?: string) => Promise<void> }) => {
    await who.onTask?.(marker, m.command);
    m.order.push("dispatch");
    m.dispatched.push(body);
    return { ok: true, sessionId: String(body["sessionId"]), task: marker };
  }),
}));
vi.mock("../lib/start-run.js", () => ({ JOB_APPROVAL_ENDED: "job-approval-ended" }));
vi.mock("../acl/policies/conversation.js", () => ({
  claimAtCreation: vi.fn(async (c: { userId: string; ids: string[]; id: string; kind: string }) => {
    m.order.push(`claim:${c.kind}:${c.ids.join("|")}:${c.id.replace(/_\d+$/, "_<ts>")}`);
    return m.claimed;
  }),
}));

const { initScheduledJobsWorker } = await import("./scheduled-jobs-worker.js");
initScheduledJobsWorker();

const fire = () => m.processor!({ id: "bull-1", data: { scheduledJobId: "job-1", userId: "user-a", agentSlug: "helper", channelId: null, conversationId: null } });

beforeEach(() => {
  m.order = [];
  m.claimed = true;
  m.rowFails = false;
  m.started = [];
  m.dispatched = [];
  m.failed = [];
  m.jobRuns = [];
  m.tasks = [];
  m.messages = [];
  m.command = undefined;
});

describe("a scheduled job's fire", () => {
  it("claims the run's conversation for the job's owner and writes its AgentRun row before dispatching it", async () => {
    await fire();
    expect(m.order).toEqual(["claim:scheduled:user-a|spaces-user-a:scheduled_job-1_<ts>", "row", "dispatch"]);
    const sessionId = m.dispatched[0]!["sessionId"];
    expect(typeof sessionId).toBe("string");
    expect(m.started).toEqual([expect.objectContaining({ sessionId, scheduledJobId: "job-1", triggerSource: "scheduled", conversationId: m.dispatched[0]!["conversationId"] })]);
  });

  it("keeps the job's text out of its rows: the run and its user message hold the run's marker", async () => {
    await fire();
    const sessionId = String(m.dispatched[0]!["sessionId"]);
    expect(m.started[0]).toMatchObject({ task: "" });
    expect(m.tasks).toEqual([[sessionId, marker]]);
    expect(m.messages).toEqual([expect.objectContaining({ role: "user", content: marker })]);
  });

  it("keeps the command the filled task starts with on the run's row, for the result's dashboard refresh", async () => {
    m.command = "/dashboard";
    await fire();
    expect(m.tasks).toEqual([[String(m.dispatched[0]!["sessionId"]), marker, "/dashboard"]]);
  });

  it("records the job's workspace on the run's row and starts the run in it", async () => {
    await fire();
    expect(m.started[0]).toMatchObject({ workspaceId: "ws-1" });
    expect(m.dispatched[0]).toMatchObject({ workspaceId: "ws-1" });
  });

  it("does not dispatch a run whose conversation someone else holds, and fails the fire for good", async () => {
    m.claimed = false;
    const { UnrecoverableError } = await import("bullmq");
    await expect(fire()).rejects.toBeInstanceOf(UnrecoverableError);
    expect(m.dispatched).toEqual([]);
    expect(m.started).toEqual([]);
    expect(m.jobRuns).toEqual([expect.objectContaining({ scheduledJobId: "job-1", status: "failed", error: "conversation-held" })]);
  });

  it("does not dispatch a run whose row can't be written: the attempt fails so BullMQ retries it", async () => {
    m.rowFails = true;
    await expect(fire()).rejects.toThrow("db down");
    expect(m.dispatched).toEqual([]);
  });
});
