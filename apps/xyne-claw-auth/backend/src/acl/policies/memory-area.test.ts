import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The memory area's policies (memory-bank, digital-twin) over an in-memory store: A owns agent "helper" in org 1, B is in org 1, C is in
 * org 2 (with its own "helper").
 */

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  admins: new Set<string>(),
  jobs: new Map<string, { id: string; data: unknown }>(),
}));

vi.mock("../../config.js", async () => ({ CONFIG: { sessionSigningKey: (await import("node:crypto")).randomBytes(32) } }));
vi.mock("../../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../../middleware/agent-acl.js", () => ({
  isAgentAdmin: vi.fn(async (userId: string, orgId: string) => state.admins.has(`${orgId}|${userId}`)),
  isOrgAdmin: vi.fn(async (userId: string, orgId: string) => state.admins.has(`${orgId}|${userId}`)),
}));
vi.mock("../../lib/users-jit.js", () => ({
  resolveCanonicalUserIdOrSelf: vi.fn(async (id: string) => (id === "a-spaces" ? "a" : id)),
  userIdAliasesFor: vi.fn(async (id: string) => [id]),
}));
vi.mock("../../queue/agent-backfill-queue.js", () => ({
  AGENT_BACKFILL_QUEUE_NAME: "agent-memory-backfill-sealed",
  getAgentBackfillQueue: () => ({ getJob: async (id: string) => state.jobs.get(id) ?? null }),
}));
// agent.ts's relation filters are beyond the testkit: owner sees and edits, "editors" edit.
vi.mock("./agent.js", () => {
  const find = (p: { orgId?: string }, slug: string) => (state.tables["Agent"] ?? []).find((a) => a["orgId"] === p.orgId && a["slug"] === slug);
  const can = (p: { ids: string[]; orgId?: string }, slug: string) => {
    const a = find(p, slug);
    return !!a && (p.ids.includes(a["ownerUserId"] as string) || ((a["editors"] as string[]) ?? []).some((e) => p.ids.includes(e)));
  };
  return {
    see: async (p: { ids: string[]; orgId?: string }, slug: string) => can(p, slug) || find(p, slug)?.["scope"] === "global",
    edit: async (p: { ids: string[]; orgId?: string }, slug: string) => can(p, slug),
    ownRun: (p: { kind: string; agentSlug?: string }, slug: string) => p.kind === "run" && p.agentSlug === slug,
  };
});
vi.mock("../../db.js", async () => {
  const { memoryDb } = await import("../memory-db.testkit.js");
  const db = memoryDb(new Proxy({}, {
    get: (_t, model: string) => state.tables[model],
    set: (_t, model: string, rows) => { state.tables[model] = rows; return true; },
  }) as never);
  return { prisma: db.client };
});

const { sealJob } = await import("../../queue/sealed-job.js");
const { grantsFor, runAs } = await import("../principal.js");
type Principal = import("../principal.js").Principal;
const { prisma } = await import("../../db.js");
const bank = await import("./memory-bank.js");
const twin = await import("./digital-twin.js");

const A: Principal = { kind: "user", userId: "a", ids: ["a", "a-spaces"], orgId: "org-1" };
const B: Principal = { kind: "user", userId: "b", ids: ["b"], orgId: "org-1" };
const D: Principal = { kind: "user", userId: "d", ids: ["d"], orgId: "org-1" };
const C: Principal = { kind: "user", userId: "c", ids: ["c"], orgId: "org-2" };
const runA = (agentSlug: string): Principal => ({ kind: "run", userId: "a", ids: ["a"], orgId: "org-1", sessionId: "s", agentSlug });
const as = <T>(p: Principal, fn: () => Promise<T> | T) => runAs(p, async () => fn());
const req = (agentSlug: string) => ({ params: { agentSlug } });

beforeEach(() => {
  state.admins = new Set();
  state.jobs = new Map();
  state.tables = {
    Agent: [
      { id: "ag-1", orgId: "org-1", slug: "helper", scope: "private", ownerUserId: "a", editors: ["d"] },
      { id: "ag-2", orgId: "org-2", slug: "helper", scope: "private", ownerUserId: "c", editors: [] },
      { id: "ag-3", orgId: "org-1", slug: "open", scope: "global", ownerUserId: "a", editors: [] },
    ],
    User: [{ id: "a", orgId: "org-1" }, { id: "b", orgId: "org-1" }, { id: "c", orgId: "org-2" }],
    PendingMemoryReview: [{ id: "rev-1", agentSlug: "helper", orgId: "org-1" }],
    PendingBatchReview: [{ id: "batch-1", agentSlug: "helper", orgId: "org-1", sessionIds: ["sess-1"] }],
    MemoryRecallHit: [
      { id: "h-a", agentSlug: "helper", userId: "a", orgId: "org-1" },
      { id: "h-b", agentSlug: "helper", userId: "b", orgId: "org-1" },
      { id: "h-c", agentSlug: "helper", userId: "c", orgId: "org-2" },
    ],
    UserMemoryCandidate: [{ id: "cand-a", userId: "a" }, { id: "cand-b", userId: "b" }],
    DigitalTwinPipelineEvent: [{ id: "ev-a", userId: "a" }],
    TwinResponseFeedback: [{ id: "fb-a", userId: "a" }, { id: "fb-b", userId: "b" }, { id: "fb-c", userId: "c" }],
    TwinBehaviorSignal: [],
  };
});

describe("memory-bank policy", () => {
  it("read: the agent visible in the caller's own org; a member who can't see it, no", async () => {
    expect(await as(A, () => bank.read(A, "helper"))).toBe(true);
    expect(await as(B, () => bank.read(B, "helper"))).toBe(false);
    expect(await as(B, () => bank.read(B, "open"))).toBe(true);
    expect(await as(C, () => bank.read(C, "open"))).toBe(false);
  });

  it("write: owner and editor; viewer and member no", async () => {
    expect(await as(D, () => bank.write(D, "helper"))).toBe(true);
    expect(await as(B, () => bank.write(B, "open"))).toBe(false);
  });

  it("wipe: owner or agent admin, never an editor, never the twin", async () => {
    expect(await as(A, () => bank.wipe(A, "helper"))).toBe(true);
    expect(await as(D, () => bank.wipe(D, "helper"))).toBe(false);
    state.admins.add("org-1|b");
    expect(await as(B, () => bank.wipe(B, "helper"))).toBe(true);
    expect(await as(A, () => bank.wipe(A, "digital-twin"))).toBe(false);
  });

  it("a run reaches only its own agent's bank", async () => {
    expect(await as(runA("helper"), () => bank.read(runA("helper"), "helper"))).toBe(true);
    expect(await as(runA("helper"), () => bank.write(runA("helper"), "digital-twin"))).toBe(false);
    expect(await as(runA("helper"), () => bank.read(runA("helper"), "open"))).toBe(false);
  });

  it("the twin's bank: any person in an org (routes keep them to their own memories)", async () => {
    expect(await as(B, () => bank.read(B, "digital-twin"))).toBe(true);
    expect(await as({ ...B, orgId: undefined }, () => bank.read({ ...B, orgId: undefined }, "digital-twin"))).toBe(false);
  });

  it("opens the agent's recall hits in the org, not another org's, only after a yes", async () => {
    expect(await as(A, async () => (await bank.read(A, "helper")) && grantsFor("MemoryRecallHit"))).toEqual([{ orgId: "org-1", agentSlug: "helper" }]);
    // Refused: nothing opens for B.
    expect(await as(B, async () => [await bank.read(B, "helper"), grantsFor("MemoryRecallHit")])).toEqual([false, []]);
  });

  it("review and batch: the caller's org's row on an agent they may edit", async () => {
    expect(await as(A, () => bank.review(A, "rev-1"))).toBe(true);
    expect(await as(B, () => bank.review(B, "rev-1"))).toBe(false);
    expect(await as(C, () => bank.review(C, "rev-1"))).toBe(false);
    expect(await as(D, () => bank.batch(D, "batch-1"))).toBe(true);
    expect(await as(C, () => bank.batch(C, "batch-1"))).toBe(false);
  });

  it("backfillJob: the job's org and the route's agent", async () => {
    state.jobs.set("j1", { id: "j1", data: sealJob("agent-memory-backfill-sealed", "j1", { orgId: "org-1", agentSlug: "helper" }) });
    state.jobs.set("plain", { id: "plain", data: { orgId: "org-1", agentSlug: "helper" } });
    expect(await as(A, () => bank.backfillJob(A, "plain", req("helper")))).toBe(false);
    expect(await as(A, () => bank.backfillJob(A, "j1", req("helper")))).toBe(true);
    expect(await as(A, () => bank.backfillJob(A, "j1", req("open")))).toBe(false);
    expect(await as(C, () => bank.backfillJob(C, "j1", req("helper")))).toBe(false);
    expect(await as(A, () => bank.backfillJob(A, "missing", req("helper")))).toBe(false);
  });
});

describe("digital-twin policy", () => {
  it("candidate and pipelineEvent: the person's own row only", async () => {
    expect(await as(A, () => twin.candidate(A, "cand-a"))).toBe(true);
    expect(await as(A, () => twin.candidate(A, "cand-b"))).toBe(false);
    expect(await as(B, () => twin.pipelineEvent(B, "ev-a"))).toBe(false);
  });

  it("orgUser: a person in the admin's own org, by canonical or Spaces id", async () => {
    expect(await as(B, () => twin.orgUser(B, "a-spaces"))).toBe(true);
    expect(await as(C, () => twin.orgUser(C, "a"))).toBe(false);
  });

  it("orgReplyMetrics: an org admin sees their org's people's reply rows, not another org's", async () => {
    expect(await as(B, async () => [await twin.orgReplyMetrics(B), grantsFor("TwinResponseFeedback")])).toEqual([false, []]);
    state.admins.add("org-1|b");
    const people = await as(B, async () => (await twin.orgReplyMetrics(B)) && grantsFor("TwinResponseFeedback"));
    expect(people).toEqual([{ userId: { in: expect.arrayContaining(["a", "b"]) } }]);
    expect(JSON.stringify(people)).not.toContain('"c"');
  });
});

