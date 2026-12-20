/** Jobs saved before they named their person and org fail cleanly instead of retrying or guessing. */
import { afterEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  pending: [] as Array<Record<string, unknown>>,
  cleared: [] as string[],
  finalized: [] as string[],
  statuses: [] as Array<[string, string, string]>,
  processor: undefined as undefined | ((job: unknown) => Promise<unknown>),
  failed: undefined as undefined | ((job: unknown, err: Error) => void),
}));

vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../lib/eval-run.js", () => ({
  listPendingEvals: vi.fn(async () => m.pending),
  claimEvalFinalize: vi.fn(async () => true),
  clearEvalState: vi.fn(async (id: string) => { m.cleared.push(id); }),
  readEvalResults: vi.fn(async () => []),
  allTerminal: () => true,
}));
vi.mock("../lib/webhook-commands/eval.js", () => ({ finalizeEval: vi.fn(async (s: { id: string }) => { m.finalized.push(s.id); }) }));
vi.mock("../acl/identity.js", () => ({
  // A person's own org is org-home when none is named.
  userPrincipal: async (userId: string, orgId: string | undefined) => ({ kind: "user", userId, ids: [userId], orgId: orgId ?? "org-home" }),
}));
vi.mock("bullmq", () => ({
  Worker: class {
    constructor(_name: string, processor: (job: unknown) => Promise<unknown>) { m.processor = processor; }
    on(event: string, fn: (job: unknown, err: Error) => void) { if (event === "failed") m.failed = fn; }
  },
}));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({}) } }));
vi.mock("../config.js", () => ({ CONFIG: {} }));
vi.mock("../repositories/index.js", () => ({
  searchEvalRepository: {
    getSheet: vi.fn(async () => null),
    updateRunStatus: vi.fn(async (runId: string, orgId: string, status: string) => { m.statuses.push([runId, orgId, status]); }),
  },
  computeSearchEvalSummary: vi.fn(),
}));
vi.mock("../lib/spaces-db.js", () => ({ getWorkspaceIdForUser: vi.fn() }));
vi.mock("../lib/users-jit.js", () => ({ spacesUserIdForClawUser: vi.fn() }));
vi.mock("xyne-claw-shared/mcp/search-eval-vespa", () => ({ searchEvalVespa: vi.fn() }));

const { initEvalSweeper, closeEvalSweeper } = await import("./eval-sweeper.js");
const { initSearchEvalRunWorker } = await import("./search-eval-run-worker.js");

afterEach(async () => {
  await closeEvalSweeper();
  vi.useRealTimers();
});

describe("eval sweeper", () => {
  it("drops an eval with no person or org, and finalizes one that names them", async () => {
    vi.useFakeTimers();
    m.pending = [
      { id: "old", dispatches: [], deadlineAt: new Date(0).toISOString() },
      { id: "new", userId: "u1", orgId: "org-1", dispatches: [], deadlineAt: new Date(0).toISOString() },
    ];
    initEvalSweeper();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(m.cleared).toEqual(["old", "new"]);
    expect(m.finalized).toEqual(["new"]);
  });
});

describe("search-eval run worker", () => {
  it("fails a job with no org instead of guessing one, and marks its run failed in its person's own org", async () => {
    initSearchEvalRunWorker();
    const job = { id: "j1", data: { runId: "run-1", sheetId: "sh", userId: "u1", permissionMode: "with", queryType: [] }, updateProgress: vi.fn() };
    await expect(m.processor!(job)).rejects.toThrow(/names no person and org/);
    m.failed!(job, new Error("x"));
    await vi.waitFor(() => expect(m.statuses).toEqual([["run-1", "org-home", "failed"]]));
  });
});
