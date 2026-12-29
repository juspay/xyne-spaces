import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
const redis = vi.hoisted(() => ({ down: false }));
vi.mock("../config.js", async () => ({ CONFIG: { sessionSigningKey: (await import("node:crypto")).randomBytes(32) } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }) }));
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      set: async (key: string, value: string) => void store.set(key, value),
      get: async (key: string) => {
        if (redis.down) throw new Error("redis down");
        return store.get(key) ?? null;
      },
    }),
  },
}));

const { markRunToolLimit, runToolLimitFor } = await import("./run-tool-limit-note.js");

const limit = { subagents: ["spaces"], direct: [], custom: ["web-search"], callableAgents: [], skills: ["triage"], collections: ["c1"], allKnowledge: false };

describe("runToolLimitFor", () => {
  beforeEach(() => {
    store.clear();
    redis.down = false;
  });

  it("reads back the limit start-run noted for the session, and nothing for another", async () => {
    await markRunToolLimit("run-1", limit);
    expect(await runToolLimitFor("run-1")).toEqual(limit);
    expect(await runToolLimitFor("run-2")).toBeUndefined();
  });

  it("keeps the note sealed: no list is readable in Redis", async () => {
    await markRunToolLimit("run-1", limit);
    expect([...store.values()].join()).not.toContain("web-search");
  });

  it("refuses a note it did not write, or one moved from another session", async () => {
    store.set("sealed:run-tool-limit:run-1", JSON.stringify(limit));
    await expect(runToolLimitFor("run-1")).rejects.toThrow(/cannot be read/);
    await markRunToolLimit("run-2", limit);
    store.set("sealed:run-tool-limit:run-3", store.get("sealed:run-tool-limit:run-2")!);
    await expect(runToolLimitFor("run-3")).rejects.toThrow(/cannot be read/);
  });

  it("throws when Redis cannot answer, rather than read as no limit", async () => {
    redis.down = true;
    await expect(runToolLimitFor("run-1")).rejects.toThrow("redis down");
  });
});
