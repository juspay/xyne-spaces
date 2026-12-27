import { expect, it, vi } from "vitest";

/** The eval workers act as the person who started the job, in their org. */
const { memoryDb } = await import("../acl/memory-db.testkit.js");
const person = (n: number) => ({ id: `u${n}`, orgId: `org-${n}`, org: { status: "ACTIVE" } });
const db = memoryDb({
  EvalGeneration: [{ id: "run-1", orgId: "org-1", status: "running", turnResults: [] }],
  EvalConversation: [],
  EvalJudge: [{ id: "j1", orgId: "org-1", name: "j" }],
  User: [person(1), person(2)],
});
vi.mock("../config.js", async () => ({ CONFIG: { sessionSigningKey: (await import("node:crypto")).randomBytes(32) } }));
vi.mock("../db.js", () => ({ prisma: db.client }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../lib/users-jit.js", () => ({ userIdAliasesFor: async (id: string) => [id] }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({ get: async () => null, del: async () => 0 }) } }));
type Handler = (job: unknown, err?: Error) => Promise<unknown>;
const workers = vi.hoisted(() => ({ process: {} as Record<string, unknown>, failed: {} as Record<string, unknown> }));
vi.mock("bullmq", () => ({
  Queue: class {},
  UnrecoverableError: class extends Error {},
  Worker: class {
    constructor(private name: string, processor: unknown) { workers.process[name] = processor; }
    on(event: string, fn: unknown) { if (event === "failed") workers.failed[this.name] = fn; }
  },
}));
vi.mock("../services/evalGenerationReplay.js", () => ({ replayTurn: vi.fn() }));
vi.mock("../services/evalJudgeClient.js", () => ({ judgeEvalTurn: vi.fn(), listEvalModels: async () => ({ defaultModel: "m" }) }));
const { sealJob } = await import("./sealed-job.js");
const { initEvalGenerationWorker } = await import("./eval-generation-worker.js");
const { initEvalJudgeWorker } = await import("./eval-judge-worker.js");

const job = (userId: string, queue = "eval-generation-sealed", id = "1") => ({ id: "1", data: sealJob(queue, id, { runId: "run-1", userId, conversationIds: [], agentSlug: "a", judges: [{ judgeId: "j1" }] }), updateProgress: async () => {} });
const status = () => db.tables["EvalGeneration"]![0]!["status"];

it("generates and fails a run only for its org", async () => {
  initEvalGenerationWorker();
  const run = workers.process["eval-generation-sealed"] as Handler;
  const failed = workers.failed["eval-generation-sealed"] as Handler;
  await run(job("u2"));
  expect(status()).toBe("running");
  // Nor one that isn't sealed, or was queued elsewhere or under another id.
  await expect(run({ ...job("u1"), data: { runId: "run-1", userId: "u1", conversationIds: [] } })).rejects.toThrow("can't be read");
  await expect(run(job("u1", "eval-judge-sealed"))).rejects.toThrow("can't be read");
  await expect(run(job("u1", "eval-generation-sealed", "2"))).rejects.toThrow("can't be read");
  expect(status()).toBe("running");
  await run(job("u1"));
  expect(status()).toBe("completed");
  void failed(job("u1"), new Error("x"));
  await vi.waitFor(() => expect(status()).toBe("failed"));
});

it("judges a run only for its org", async () => {
  initEvalJudgeWorker();
  const run = workers.process["eval-judge-sealed"] as Handler;
  await expect(run(job("u2", "eval-judge-sealed"))).rejects.toThrow("Run not found");
  await expect(run(job("u1", "eval-judge-sealed"))).resolves.not.toThrow();
});
