import { expect, it, vi } from "vitest";

const store = vi.hoisted(() => new Map<string, string>());
vi.mock("../redis.js", () => ({
  redisService: { getConnection: () => ({ get: async (k: string) => store.get(k) ?? null, set: async (k: string, v: string) => (store.set(k, v), "OK") }) },
}));
vi.mock("../config.js", async () => ({ CONFIG: { sessionSigningKey: (await import("node:crypto")).randomBytes(32) } }));
vi.mock("../db.js", () => ({ prisma: {} }));

const { bindRun, boundRun } = await import("./callback-binding.js");

it("names a stream's run only from the record bindRun kept for that stream", async () => {
  const run = { sid: "sess-1", userId: "u1", orgId: "o1", conversationId: "c1", agentSlug: "a" };
  await bindRun("st-1", run);
  expect(await boundRun("st-1")).toEqual(run);
  store.set("claw:result-stream:st-2", store.get("claw:result-stream:st-1")!);
  store.set("claw:result-stream:st-3", "sess-1");
  for (const stream of ["st-2", "st-3", "st-4"]) expect(await boundRun(stream)).toBeNull();
});
