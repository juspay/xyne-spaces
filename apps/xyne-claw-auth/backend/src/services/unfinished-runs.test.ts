import { beforeEach, describe, expect, it, vi } from "vitest";

const NOW = Date.parse("2026-12-26T12:00:00Z");
const minutesAgo = (n: number) => new Date(NOW - n * 60_000);
const OWN = "http://claw.invalid/claw/api/v1/internal/run-stream/st1/callback";

const m = vi.hoisted(() => ({
  runs: [] as Array<Record<string, unknown>>,
  owned: new Set<string>(),
  waiting: new Set<string>(),
  beforeOwned: undefined as (() => void) | undefined,
  recovering: new Set<string>(),
  device: [] as Array<{ sessionId: string; status: string; updatedAt?: Date }>,
  /** Runs asked for by session once more, and what they are by then. */
  now: new Map<string, string>(),
  storageDown: false,
  redis: new Map<string, number>(),
  /** What happens while the saved result is looked up. */
  duringHeldCheck: undefined as (() => void) | undefined,
  saved: new Map<string, Record<string, unknown>>(),
  posts: [] as Array<{ url: string; body: Record<string, unknown> }>,
  status: 200,
  failed: [] as string[],
  ended: [] as unknown[],
  messages: [] as unknown[],
  readAs: [] as unknown[],
}));
vi.mock("../lib/callback-binding.js", () => ({ boundRun: async (streamId: string, sid: string) => (streamId === "stream-1" ? { sid, assistantMessageId: "msg-1" } : null) }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../acl/principal.js", () => ({ runAs: (p: unknown, fn: () => unknown) => (m.readAs.push(p), fn()) }));
vi.mock("../acl/identity.js", () => ({
  servicePrincipal: (name: string) => ({ service: name }),
  userPrincipal: async (userId: string) => ({ userId }),
  agentPrincipal: (_org: string, slug: string) => ({ agent: slug }),
}));
vi.mock("../db.js", () => ({
  prisma: {
    agentRun: {
      findUnique: async ({ where }: { where: { sessionId: string } }) => m.runs.find((r) => r["sessionId"] === where.sessionId) ?? null,
      findMany: async ({ where, take, cursor }: { where: { startedAt: { lt: Date }; sessionId?: { in: string[] } }; take: number; cursor?: { id: string } }) =>
        where.sessionId ? where.sessionId.in.map((sessionId) => ({ sessionId, status: m.now.get(sessionId) ?? "running" })) : m.runs.filter((r) => (r["startedAt"] as Date) < where.startedAt.lt && (!cursor || (r["id"] as string) > cursor.id)).slice(0, take),
    },
    localHarnessRun: {
      findFirst: async ({ where }: { where: { sessionId: string; OR: [{ status: { in: string[] } }, { status: string; updatedAt: { gt: Date } }] } }) =>
        m.device.find((d) => where.sessionId === d.sessionId && (where.OR[0].status.in.includes(d.status) || (d.status === where.OR[1].status && (d.updatedAt ?? new Date(NOW)) > where.OR[1].updatedAt.gt))) ?? null,
    },
  },
}));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({ get: async (k: string) => m.redis.get(k) ?? null, incr: async (k: string) => (m.redis.set(k, (m.redis.get(k) ?? 0) + 1), m.redis.get(k)), expire: async () => 1 }) } }));
vi.mock("../lib/agent-run-health.js", () => ({
  LOST_IDLE_MS: 3_600_000,
  LOST_RUN_ERROR: "lost",
  lastActivityAt: (startedAt: Date, calls: Array<{ at: number }> | null) => Math.max(startedAt.getTime(), ...(calls ?? []).map((c) => c.at)),
  ownedSessions: async (ids: string[]) => (m.beforeOwned?.(), new Set(ids.filter((id) => m.owned.has(id)))),
}));
vi.mock("../queue/run-execution-queue.js", () => ({ isRunInQueue: async (id: string) => m.waiting.has(id) }));
vi.mock("../queue/run-recovery-worker.js", () => ({ hasActiveRunRecovery: async (id: string) => (m.duringHeldCheck?.(), m.recovering.has(id)) }));
vi.mock("../repositories/agentRunRepository.js", () => ({ RETAKE_RESULT_MS: 600_000 }));
vi.mock("../repositories/index.js", () => ({ agentRunRepository: { failIfRunning: async (id: string) => void m.failed.push(id), endIfRunning: async (...args: unknown[]) => void m.ended.push(args) }, chatMessageRepository: { finishRunning: async (...args: unknown[]) => void m.messages.push(args) } }));
vi.mock("./storageService.js", () => ({
  gcsService: {
    has: async (path: string) => {
      if (m.storageDown) throw new Error("storage down");
      return m.saved.has(path);
    },
    getFileBuffer: async (path: string) => {
      const saved = m.saved.get(path);
      if (!saved) throw new Error("404");
      return Buffer.from(JSON.stringify(saved));
    },
  },
}));
vi.mock("../lib/internal-service-auth.js", () => ({
  isOwnUrl: (url: string) => url.startsWith("http://claw.invalid/"),
  postRunCallback: async (_run: unknown, url: string, body: Record<string, unknown>) => (m.posts.push({ url, body }), { ok: m.status === 200, status: m.status }),
}));

const { sweepUnfinishedRuns } = await import("./unfinished-runs.js");
const { PLATFORM_TEXT } = await import("../lib/transit.js");
const run = (over: Record<string, unknown> = {}) =>
  m.runs.push({ id: `r${String(m.runs.length).padStart(4, "0")}`, sessionId: "s1", userId: "user-a", orgId: "org-1", agentSlug: "helper", parentSessionId: null, resultKey: null, conversationId: "chat-1", workspaceId: null, callbackUrl: OWN, startedAt: minutesAgo(90), resultTakenAt: null, toolInvocations: null, ...over });
const save = (over: Record<string, unknown> = {}) => m.saved.set("claw-results/s1.json", { status: "completed", sessionId: "s1", completedAt: minutesAgo(10).toISOString(), result: "⟦ref:r_a⟧", toolsUsed: ["bash"], ...over });
const sweep = () => sweepUnfinishedRuns(NOW);

beforeEach(() => {
  m.runs.length = m.device.length = m.posts.length = m.failed.length = m.ended.length = m.messages.length = m.readAs.length = 0;
  for (const set of [m.owned, m.waiting, m.recovering, m.saved, m.now, m.redis]) set.clear();
  m.status = 200;
  m.storageDown = false;
  m.beforeOwned = m.duringHeldCheck = undefined;
});

describe("a run whose result never came", () => {
  it("gets the result the runtime saved, six minutes after it finished", async () => {
    run({ startedAt: minutesAgo(12) });
    save({ completedAt: minutesAgo(3).toISOString() });
    await sweep();
    expect(m.posts).toEqual([]);
    save();
    await sweep();
    expect(m.posts).toEqual([{ url: OWN, body: expect.objectContaining({ sessionId: "s1", status: "completed", result: "⟦ref:r_a⟧", toolsUsed: ["bash"] }) }]);
    expect(m.failed).toEqual([]);
  });

  it("ends after an hour without a sign of life, and says so", async () => {
    run();
    await sweep();
    expect(m.posts).toEqual([{ url: OWN, body: expect.objectContaining({ sessionId: "s1", status: "failed", error: PLATFORM_TEXT.unfinished }) }]);
    // Its callback ends it, once the person was told.
    expect(m.failed).toEqual([]);
  });

  it.each([["its callback refuses it", {}, 403], ["its callback is down for a day", { startedAt: minutesAgo(25 * 60) }, 503], ["it has no callback of ours", { callbackUrl: null }, 200]])("ends in its row, as its person, when %s", async (_name, over, status) => {
    m.status = status;
    run(over);
    await sweep();
    expect(m.failed).toEqual(["s1"]);
    expect(m.readAs.at(-1)).toEqual({ userId: "user-a" });
  });

  it("is found under the key its result was saved by", async () => {
    run({ resultKey: "slack-event-1" });
    m.saved.set("claw-results/slack-event-1.json", { status: "completed", sessionId: "s1", completedAt: minutesAgo(80).toISOString(), result: "hi" });
    await sweep();
    expect(m.posts).toEqual([expect.objectContaining({ body: expect.objectContaining({ status: "completed", result: "hi" }) })]);
  });

  it.each([["the storage", () => void (m.storageDown = true)], ["its callback", () => void (m.status = 503)]])("is looked at again when %s is down", async (_name, down) => {
    run();
    save({ completedAt: minutesAgo(80).toISOString() });
    down();
    await sweep();
    expect([m.failed, m.ended]).toEqual([[], []]);
    m.storageDown = false;
    m.status = 200;
    m.posts.length = 0;
    await sweep();
    expect(m.posts).toEqual([expect.objectContaining({ body: expect.objectContaining({ status: "completed" }) })]);
  });

  it("is told of a lost run again when its callback was down", async () => {
    run();
    m.status = 503;
    await sweep();
    expect(m.failed).toEqual([]);
  });

  it("waits while a pod stores the result it took, and is offered it again when that pod went away", async () => {
    run({ resultTakenAt: minutesAgo(9) });
    save();
    for (let i = 0; i < 5; i++) await sweep();
    expect([m.posts, m.ended]).toEqual([[], []]);
    m.runs[0]!["resultTakenAt"] = minutesAgo(11);
    await sweep();
    expect(m.posts).toHaveLength(1);
    expect(m.ended).toEqual([]);
  });

  it.each([["as completed", true], ["as failed", false]])("ends here %s when its callback was given it three times and never ended it", async (_name, finished) => {
    run();
    if (finished) save();
    for (let i = 0; i < 3; i++) await sweep();
    expect([m.posts.length, m.ended, m.failed]).toEqual([3, [], []]);
    await sweep();
    expect(m.posts).toHaveLength(3);
    expect([m.ended, m.failed]).toEqual(finished ? [[["s1", "completed", "⟦ref:r_a⟧"]], []] : [[], ["s1"]]);
  });

  it("gets its result when it finishes while the sweep looks who holds it", async () => {
    run();
    m.duringHeldCheck = () => void save({ completedAt: minutesAgo(0).toISOString() });
    await sweep();
    expect(m.posts).toEqual([]);
    m.duringHeldCheck = undefined;
    await sweepUnfinishedRuns(NOW + 6 * 60_000);
    expect(m.posts).toEqual([expect.objectContaining({ body: expect.objectContaining({ status: "completed" }) })]);
  });

  it.each([["its answer", true], ["word that it didn't finish", false]])("leaves %s in its chat when its callback refuses it", async (_name, finished) => {
    run({ callbackUrl: "http://claw.invalid/claw/api/v1/internal/run-stream/stream-1/callback" });
    if (finished) save();
    m.status = 403;
    await sweep();
    expect(m.messages).toEqual([["msg-1", finished ? { content: "⟦ref:r_a⟧", status: "completed" } : { content: PLATFORM_TEXT.unfinished, status: "failed" }]]);
  });

  it("ends when its hand-over from a device stopped an hour ago", async () => {
    run();
    m.device.push({ sessionId: "s1", status: "failing_over", updatedAt: minutesAgo(61) });
    await sweep();
    expect(m.posts).toHaveLength(1);
  });

  it("is not given another attempt's result", async () => {
    run({ startedAt: minutesAgo(20) });
    save({ sessionId: "s0" });
    await sweep();
    expect(m.posts).toEqual([]);
  });

  it("is looked at beyond the first page", async () => {
    for (let i = 0; i < 250; i++) run({ sessionId: `x${i}` });
    await sweep();
    expect(m.posts).toHaveLength(250);
  });
});

describe("a run that goes on", () => {
  const untouched = async () => {
    await sweep();
    expect([m.posts, m.failed, m.ended]).toEqual([[], [], []]);
  };

  it("is left alone while a runtime pod owns it, for hours", async () => {
    run({ startedAt: minutesAgo(5 * 60) });
    m.owned.add("s1");
    await untouched();
  });

  it.each(["queued", "claimed", "running", "awaiting_approval", "failing_over"])("is left alone while its person's device has it (%s)", async (status) => {
    run();
    m.device.push({ sessionId: "s1", status });
    await untouched();
  });

  it("is left alone when a pod takes it while the sweep looks", async () => {
    run();
    let looks = 0;
    m.beforeOwned = () => void (++looks === 2 && m.owned.add("s1"));
    await untouched();
  });

  it("is left alone when it ends while the sweep looks", async () => {
    run();
    m.now.set("s1", "completed");
    await untouched();
  });

  it("is left alone while its caller goes on, for a delegated run", async () => {
    run({ sessionId: "s1-a2a-t1", parentSessionId: "s1", callbackUrl: null });
    await untouched();
    m.now.set("s1", "failed");
    m.owned.add("s1");
    await untouched();
    m.owned.clear();
    await sweep();
    expect(m.failed).toEqual(["s1-a2a-t1"]);
  });

  it("is left alone while it waits in the run queue", async () => {
    run();
    m.waiting.add("s1");
    await untouched();
  });

  it("is left to run recovery when that watches it", async () => {
    run();
    save();
    m.recovering.add("s1");
    await untouched();
  });

  it("is left alone within an hour of its last tool call", async () => {
    run({ toolInvocations: [{ at: minutesAgo(30).getTime() }] });
    await untouched();
  });
});
