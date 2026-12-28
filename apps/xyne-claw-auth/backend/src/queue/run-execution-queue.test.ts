import { expect, it, vi } from "vitest";

const jobs = vi.hoisted(() => new Map<string, { id: string; data: unknown; getState: () => Promise<string> }>());
vi.mock("bullmq", () => ({
  UnrecoverableError: class extends Error {},
  Queue: class {
    async getJob(id: string) { return jobs.get(id); }
    async add(_name: string, data: unknown, { jobId }: { jobId: string }) { jobs.set(jobId, { id: jobId, data, getState: async () => "waiting" }); }
  },
}));
vi.mock("../config.js", async () => ({ CONFIG: { runQueueMaxAttempts: 4, sessionSigningKey: (await import("node:crypto")).randomBytes(32) } }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({}) } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }));

const { enqueueRun, openQueuedRun } = await import("./run-execution-queue.js");

it("a waiting run holds nothing readable, and opens only as the run it was queued as", async () => {
  await enqueueRun({ sessionId: "s1", userId: "u1", sessionToken: "run-token" });
  expect(JSON.stringify(jobs.get("s1")!.data)).not.toMatch(/u1|run-token/);
  expect(await openQueuedRun("s1")).toEqual({ sessionId: "s1", userId: "u1", sessionToken: "run-token" });

  jobs.set("s2", { ...jobs.get("s1")!, id: "s2" });
  jobs.set("s3", { ...jobs.get("s1")!, id: "s3", data: { sessionId: "s3", userId: "u1" } });
  for (const id of ["s2", "s3", "none"]) expect(await openQueuedRun(id)).toBeNull();
});
