import { describe, expect, it, vi } from "vitest";

/**
 * Review batches are one per (org, agent, day): two orgs whose agents share a slug each get their
 * own batch for the same day. Runs against the real backstop with the table's unique key.
 */

const state = vi.hoisted(() => ({ tables: {} as Record<string, Array<Record<string, unknown>>> }));

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }), createTraceId: () => "t" }));
vi.mock("../lib/users-jit.js", () => ({ userIdAliasesFor: vi.fn(async (id: string) => [id]) }));
vi.mock("../lib/cron-leader-lock.js", () => ({ acquireCronLeaderLock: vi.fn() }));
vi.mock("./sessionHeuristic.js", () => ({ shouldReviewSession: () => ({ include: true }) }));
vi.mock("./sessionCurator.js", () => ({
  classifySessionSubsystemForBank: vi.fn(async () => { throw new Error("no curation in tests"); }),
  distillSession: vi.fn(async () => { throw new Error("no curation in tests"); }),
}));
vi.mock("./memoryHygieneService.js", () => ({ runNightlyMemoryHygiene: vi.fn() }));
vi.mock("./memoryRetentionService.js", () => ({ runRetentionSweep: vi.fn() }));
vi.mock("xyne-claw-shared", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMemoryProvider: () => ({ ensureBank: async () => { throw new Error("no memory in tests"); } }),
}));
vi.mock("../db.js", async () => {
  const { memoryDb } = await import("../acl/memory-db.testkit.js");
  const db = memoryDb(new Proxy({}, {
    get: (_t, model: string) => state.tables[model],
    set: (_t, model: string, rows) => { state.tables[model] = rows; return true; },
  }) as never, { PendingBatchReview: [["orgId", "agentSlug", "reviewDate"]] });
  return { prisma: db.client };
});

const { asSessionUser, backfillBatches } = await import("./memoryCronService.js");
const { currentPrincipal, runAs } = await import("../acl/principal.js");
const { servicePrincipal } = await import("../acl/identity.js");

const day = "2026-12-01";
const run = (orgId: string, sessionId: string) => ({
  id: sessionId, sessionId, userId: `u-${orgId}`, agentSlug: "helper", orgId, conversationId: null, channelId: null,
  task: "t", result: "r", toolsUsed: [], toolInvocations: [], tokensIn: 1, tokensOut: 1, status: "completed",
  startedAt: new Date(`${day}T10:00:00.000Z`), completedAt: new Date(`${day}T10:05:00.000Z`),
});

describe("nightly review batches", () => {
  it("two orgs with the same agent slug each get a batch for the day", async () => {
    state.tables = {
      Agent: ["org-1", "org-2"].map((orgId) => ({ id: `${orgId}-helper`, orgId, slug: "helper", config: { memoryEnabled: true } })),
      AgentRun: [run("org-1", "s1"), run("org-2", "s2")],
      PendingBatchReview: [],
    };
    for (const orgId of ["org-1", "org-2"]) {
      const out = await runAs(servicePrincipal("scheduler"), () => backfillBatches(orgId, "helper", { from: day, to: day }));
      expect(out.batchesCreated).toBe(1);
    }
    const batches = state.tables["PendingBatchReview"]!;
    expect(batches.map((b) => [b["orgId"], b["agentSlug"], b["reviewDate"], b["sessionIds"]])).toEqual([
      ["org-1", "helper", day, ["s1"]],
      ["org-2", "helper", day, ["s2"]],
    ]);
  });
});

describe("curating a session (asSessionUser)", () => {
  const t = { ...run("org-1", "s1"), conversationId: null } as never;
  const editor = { kind: "user" as const, userId: "editor", ids: ["editor"], orgId: "org-1" };

  it("an editor's backfill curates as the editor, in the session's org only", async () => {
    await expect(runAs(editor, () => asSessionUser(t, async () => currentPrincipal()))).resolves.toBe(editor);
    await expect(runAs({ ...editor, orgId: "org-2" }, () => asSessionUser(t, async () => "ran"))).rejects.toThrow(/not in the curator's org/);
  });

  it("only the scheduler switches to the session's person, while they are in its org, or to its agent", async () => {
    state.tables = {
      Organization: [{ id: "org-1", status: "ACTIVE" }],
      User: [{ id: "u-org-1", orgId: "org-1" }],
      OrgMember: [{ id: "m1", userId: "u-org-1", orgId: "org-1", leftAt: null }],
    };
    const p = await runAs(servicePrincipal("scheduler"), () => asSessionUser(t, async () => currentPrincipal()));
    expect(p).toMatchObject({ kind: "user", userId: "u-org-1", orgId: "org-1" });
    state.tables["OrgMember"]![0]!["leftAt"] = new Date();
    await expect(runAs(servicePrincipal("scheduler"), () => asSessionUser(t, async () => "ran"))).rejects.toThrow(/not in its org/);
    const own = { ...run("org-1", "s1"), conversationId: null, userId: "agent" } as never;
    expect(await runAs(servicePrincipal("scheduler"), () => asSessionUser(own, async () => currentPrincipal()))).toMatchObject({ orgId: "org-1" });
    await expect(runAs(servicePrincipal("xyne-spaces"), () => asSessionUser(t, async () => "ran"))).rejects.toThrow(/only the scheduler/);
    await expect(asSessionUser(t, async () => "ran")).rejects.toThrow(/only the scheduler/);
  });
});
