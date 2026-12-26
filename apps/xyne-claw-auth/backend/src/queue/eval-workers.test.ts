import { expect, it, vi } from "vitest";

/** The eval workers act as the person who started the job, in their org. */
const { memoryDb } = await import("../acl/memory-db.testkit.js");
const person = (n: number) => ({ id: `u${n}`, orgId: `org-${n}`, org: { id: `org-${n}`, status: "ACTIVE" } });
const member = (n: number, leftAt: Date | null = null) => ({ id: `m${n}`, userId: `u${n}`, orgId: `org-${n}`, leftAt });
const db = memoryDb({
  EvalGeneration: [{ id: "run-1", orgId: "org-1", status: "running", turnResults: [] }],
  EvalConversation: [],
  EvalJudge: [{ id: "j1", orgId: "org-1", name: "j" }],
  User: [person(1), person(2), person(3)],
  OrgMember: [member(1), member(2), member(3, new Date())],
});
vi.mock("../db.js", () => ({ prisma: db.client }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../lib/users-jit.js", () => ({ userIdAliasesFor: async (id: string) => [id] }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({ get: async () => null, del: async () => 0 }) } }));
type Handler = (job: unknown, err?: Error) => Promise<unknown>;
const workers = vi.hoisted(() => ({ process: {} as Record<string, unknown>, failed: {} as Record<string, unknown> }));
vi.mock("bullmq", () => ({
  Queue: class {},
  Worker: class {
    constructor(private name: string, processor: unknown) { workers.process[name] = processor; }
    on(event: string, fn: unknown) { if (event === "failed") workers.failed[this.name] = fn; }
  },
}));
vi.mock("../services/evalGenerationReplay.js", () => ({ replayTurn: vi.fn() }));
vi.mock("../services/evalJudgeClient.js", () => ({ judgeEvalTurn: vi.fn(), listEvalModels: async () => ({ defaultModel: "m" }) }));
const sweeps = vi.hoisted(() => ({ cleared: [] as string[], finalized: [] as string[] }));
vi.mock("../lib/eval-run.js", () => {
  const pending = [{ id: "left", userId: "u3", orgId: "org-3" }, { id: "stays", userId: "u1", orgId: "org-1" }];
  return {
    listPendingEvals: async () => pending.map((s) => ({ ...s, dispatches: [], deadlineAt: new Date(0).toISOString() })),
    readEvalResults: async () => [],
    allTerminal: () => true,
    claimEvalFinalize: async () => true,
    clearEvalState: async (id: string) => void sweeps.cleared.push(id),
  };
});
vi.mock("../lib/webhook-commands/eval.js", () => ({ finalizeEval: async (s: { id: string }) => void sweeps.finalized.push(s.id) }));
const { initEvalSweeper } = await import("./eval-sweeper.js");
const { initEvalGenerationWorker } = await import("./eval-generation-worker.js");
const { initEvalJudgeWorker } = await import("./eval-judge-worker.js");

const job = (userId: string) => ({ id: "1", data: { runId: "run-1", userId, conversationIds: [], agentSlug: "a", judges: [{ judgeId: "j1" }] }, updateProgress: async () => {} });
const status = () => db.tables["EvalGeneration"]![0]!["status"];

it("generates and fails a run only for its org", async () => {
  initEvalGenerationWorker();
  const run = workers.process["eval-generation"] as Handler;
  const failed = workers.failed["eval-generation"] as Handler;
  await run(job("u2"));
  expect(status()).toBe("running");
  await run(job("u1"));
  expect(status()).toBe("completed");
  void failed(job("u1"), new Error("x"));
  await vi.waitFor(() => expect(status()).toBe("failed"));
});

it("judges a run only for its org", async () => {
  initEvalJudgeWorker();
  const run = workers.process["eval-judge"] as Handler;
  await expect(run(job("u2"))).rejects.toThrow("Run not found");
  await expect(run(job("u1"))).resolves.not.toThrow();
});

it("drops a pending comparison once its person is no longer in the org, and reports the others", async () => {
  vi.useFakeTimers();
  initEvalSweeper();
  await vi.advanceTimersByTimeAsync(15_000);
  vi.useRealTimers();
  expect(sweeps.cleared).toEqual(["left", "stays"]);
  expect(sweeps.finalized).toEqual(["stays"]);
});
