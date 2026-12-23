import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ values: new Map<string, string>(), sets: new Map<string, Set<string>>() }));

vi.mock("../../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      get: async (k: string) => m.values.get(k) ?? null,
      del: async (...keys: string[]) => keys.filter((k) => m.values.delete(k) || m.sets.delete(k)).length,
      smembers: async (k: string) => [...(m.sets.get(k) ?? [])],
      multi: () => {
        const tx = {
          sadd: (k: string, v: string) => (m.sets.set(k, (m.sets.get(k) ?? new Set()).add(v)), tx),
          expire: () => tx,
          setex: (k: string, _ttl: number, v: string) => (m.values.set(k, v), tx),
          exec: async () => [[null, 1]],
        };
        return tx;
      },
    }),
  },
}));

const { invalidateServiceTokens, setToken } = await import("./token-cache.js");

describe("invalidateServiceTokens", () => {
  beforeEach(() => {
    m.values.clear();
    m.sets.clear();
  });

  it("drops every token cached for the service, and no other service's", async () => {
    const expiresAt = new Date(Date.now() + 600_000);
    await setToken("t1", "crm", "a@example.com", "one", expiresAt);
    await setToken("t1", "crm", "b@example.com", "two", expiresAt);
    await setToken("t1", "wiki", "a@example.com", "three", expiresAt);
    await invalidateServiceTokens("t1", "crm");
    expect([...m.values.values()]).toEqual(["three"]);
    expect(m.sets.size).toBe(1);
  });
});
