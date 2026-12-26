import { expect, it, vi } from "vitest";

/** The queue's Lua, by what it does: enqueue (4 keys), pop (3). */
const r = vi.hoisted(() => ({ lists: new Map<string, string[]>(), payloads: new Map<string, string>(), slots: new Set<string>(), agents: new Set<string>() }));
vi.mock("../redis.js", () => {
  const push = (queue: string, sid: string, raw: string) => (r.payloads.set(sid, raw), r.lists.set(queue, [...(r.lists.get(queue) ?? []), sid]));
  const multi = { hset: (_k: string, sid: string, raw: string) => (r.payloads.set(sid, raw), multi), lpush: (k: string, sid: string) => (r.lists.set(k, [sid, ...(r.lists.get(k) ?? [])]), multi), pexpire: () => multi, exec: async () => [] };
  const redis = {
    eval: async (_lua: string, n: number, ...a: string[]) => {
      if (n === 4) {
        push(a[0]!, a[4]!, a[5]!);
        r.agents.add(a[7]!);
        return 1;
      }
      const sid = r.lists.get(a[1]!)?.shift();
      if (!sid) return null;
      r.slots.add(sid);
      return [sid, r.payloads.get(sid)];
    },
    multi: () => multi,
    smembers: async () => [...r.agents],
    zrange: async () => [],
    zcard: async () => r.slots.size,
    llen: async (k: string) => r.lists.get(k)?.length ?? 0,
    srem: async () => 1,
    zrem: async (_k: string, ...sids: string[]) => sids.forEach((s) => r.slots.delete(s)),
  };
  return { redisService: { getConnection: () => redis } };
});
vi.mock("../config.js", async () => ({ CONFIG: { sessionSigningKey: (await import("node:crypto")).randomBytes(32) } }));
vi.mock("../db.js", () => ({ prisma: {} }));
vi.mock("../queue/run-recovery-worker.js", () => ({ hasActiveRunRecovery: vi.fn(), getRecoveryRootSessionId: vi.fn() }));

const { drainAgentRunQueues, enqueueAutomationRun, setAutomationRunDispatcher } = await import("./agent-run-queue.js");

it("starts a queued automation as it was queued, also on a second try, and frees the slot of one it can't read", async () => {
  const run = (sessionId: string) => ({ sessionId, agentSlug: "helper", orgId: "org-1", body: { userId: "user-a" }, enqueuedAt: 1, attempts: 0 });
  const seen: Array<{ sessionId: string; attempts: number; body: unknown }> = [];
  setAutomationRunDispatcher(async (q) => (seen.push(q), { status: seen.length === 1 ? 503 : 200, body: {} }), async () => undefined);
  await enqueueAutomationRun("org-1:helper", run("s-1"));
  await enqueueAutomationRun("org-1:helper", run("s-2"));
  await enqueueAutomationRun("org-1:helper", run("s-3"));
  expect([...r.payloads.values()].join()).not.toContain("user-a");
  r.payloads.set("s-2", r.payloads.get("s-1")!);
  r.payloads.set("s-3", JSON.stringify(run("s-3")));
  await drainAgentRunQueues();
  await drainAgentRunQueues();
  expect(seen).toEqual([run("s-1"), { ...run("s-1"), attempts: 1 }]);
  expect([...r.slots]).toEqual(["s-1"]);
});
