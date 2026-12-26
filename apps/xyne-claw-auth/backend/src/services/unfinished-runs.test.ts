import { beforeEach, describe, expect, it, vi } from "vitest";

const NOW = Date.parse("2026-12-26T12:00:00Z");
const minutesAgo = (n: number) => new Date(NOW - n * 60_000);
const OWN = "http://claw.invalid/claw/api/v1/internal/run-stream/st1/callback";

const m = vi.hoisted(() => ({
  runs: [] as Array<Record<string, unknown>>,
  owned: new Set<string>(),
  waiting: new Set<string>(),
  recovering: new Set<string>(),
  device: [] as Array<{ sessionId: string; status: string }>,
  saved: new Map<string, Record<string, unknown>>(),
  posts: [] as Array<{ url: string; body: Record<string, unknown> }>,
  accept: true,
  failed: [] as string[],
  readAs: [] as unknown[],
}));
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
      findMany: async ({ where, take, cursor }: { where: { startedAt: { lt: Date } }; take: number; cursor?: { id: string } }) =>
        m.runs.filter((r) => (r["startedAt"] as Date) < where.startedAt.lt && (!cursor || (r["id"] as string) > cursor.id)).slice(0, take),
    },
    localHarnessRun: {
      findMany: async ({ where }: { where: { sessionId: { in: string[] }; status: { in: string[] } } }) =>
        m.device.filter((d) => where.sessionId.in.includes(d.sessionId) && where.status.in.includes(d.status)),
    },
  },
}));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({}) } }));
vi.mock("../lib/agent-run-health.js", () => ({
  LOST_IDLE_MS: 3_600_000,
  LOST_RUN_ERROR: "lost",
  lastActivityAt: (startedAt: Date, calls: Array<{ at: number }> | null) => Math.max(startedAt.getTime(), ...(calls ?? []).map((c) => c.at)),
  ownedSessions: async () => m.owned,
}));
vi.mock("../queue/run-execution-queue.js", () => ({ isRunWaitingInQueue: async (id: string) => m.waiting.has(id) }));
vi.mock("../queue/run-recovery-worker.js", () => ({ hasActiveRunRecovery: async (id: string) => m.recovering.has(id) }));
vi.mock("../repositories/index.js", () => ({ agentRunRepository: { failIfRunning: async (id: string) => void m.failed.push(id) } }));
vi.mock("./storageService.js", () => ({
  gcsService: {
    getFileBuffer: async (path: string) => {
      const saved = m.saved.get(path);
      if (!saved) throw new Error("404");
      return Buffer.from(JSON.stringify(saved));
    },
  },
}));
vi.mock("../lib/internal-service-auth.js", () => ({
  isOwnUrl: (url: string) => url.startsWith("http://claw.invalid/"),
  postRunCallback: async (_run: unknown, url: string, body: Record<string, unknown>) => (m.posts.push({ url, body }), { ok: m.accept, status: m.accept ? 200 : 503 }),
}));

const { sweepUnfinishedRuns } = await import("./unfinished-runs.js");
const { PLATFORM_TEXT } = await import("../lib/transit.js");
const run = (over: Record<string, unknown> = {}) =>
  m.runs.push({ id: `r${String(m.runs.length).padStart(4, "0")}`, sessionId: "s1", userId: "user-a", orgId: "org-1", agentSlug: "helper", conversationId: "chat-1", workspaceId: null, callbackUrl: OWN, startedAt: minutesAgo(90), toolInvocations: null, ...over });
const save = (over: Record<string, unknown> = {}) => m.saved.set("claw-results/s1.json", { status: "completed", sessionId: "s1", completedAt: minutesAgo(10).toISOString(), result: "⟦ref:r_a⟧", toolsUsed: ["bash"], ...over });
const sweep = () => sweepUnfinishedRuns(NOW);

beforeEach(() => {
  m.runs.length = m.device.length = m.posts.length = m.failed.length = m.readAs.length = 0;
  for (const set of [m.owned, m.waiting, m.recovering, m.saved]) set.clear();
  m.accept = true;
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
    expect(m.failed).toEqual(["s1"]);
  });

  it.each([["its callback can't take it", { }, false], ["it has no callback of ours", { callbackUrl: null }, true]])("ends in its row, as its person, when %s", async (_name, over, accept) => {
    m.accept = accept;
    run(over);
    await sweep();
    expect(m.failed).toEqual(["s1"]);
    expect(m.readAs.at(-1)).toEqual({ userId: "user-a" });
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
    expect([m.posts, m.failed]).toEqual([[], []]);
  };

  it("is left alone while a runtime pod owns it, for hours", async () => {
    run({ startedAt: minutesAgo(5 * 60) });
    m.owned.add("s1");
    await untouched();
  });

  it.each(["queued", "claimed", "running", "awaiting_approval"])("is left alone while its person's device has it (%s)", async (status) => {
    run();
    m.device.push({ sessionId: "s1", status });
    await untouched();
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
