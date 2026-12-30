import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
const redis = vi.hoisted(() => ({ down: false, beforeSet: undefined as (() => void) | undefined }));
const rows = vi.hoisted(() => ({ byId: new Map<string, { metadata: unknown }>(), reads: 0, down: false }));
vi.mock("../db.js", () => ({
  prisma: {
    agentRun: {
      findUnique: async ({ where }: { where: { sessionId: string } }) => {
        rows.reads += 1;
        if (rows.down) throw new Error("db down");
        return rows.byId.get(where.sessionId) ?? null;
      },
      update: async ({ where, data }: { where: { sessionId: string }; data: { metadata: unknown } }) => {
        rows.byId.set(where.sessionId, { metadata: data.metadata });
        return {};
      },
    },
  },
}));
vi.mock("../config.js", async () => ({ CONFIG: { sessionSigningKey: (await import("node:crypto")).randomBytes(32) } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }) }));
vi.mock("../redis.js", () => ({
  redisService: {
    getConnection: () => ({
      set: async (key: string, value: string, ...flags: unknown[]) => {
        if (flags.includes("NX") && store.has(key)) return null;
        redis.beforeSet?.();
        if (flags.includes("NX") && store.has(key)) return null;
        store.set(key, value);
        return "OK";
      },
      get: async (key: string) => {
        if (redis.down) throw new Error("redis down");
        return store.get(key) ?? null;
      },
    }),
  },
}));

const { markRunToolLimit, recordRunToolLimit, runToolLimitFor } = await import("./run-tool-limit-note.js");

const limit = { subagents: ["spaces"], direct: [], custom: ["web-search"], callableAgents: [], skills: ["triage"], collections: ["c1"], allKnowledge: false };

describe("runToolLimitFor", () => {
  beforeEach(() => {
    store.clear();
    redis.down = false;
    redis.beforeSet = undefined;
    rows.byId.clear();
    rows.reads = 0;
    rows.down = false;
  });

  it("reads back the limit start-run noted for the session, and nothing for another", async () => {
    await markRunToolLimit("run-1", limit);
    expect(await runToolLimitFor("run-1")).toEqual(limit);
    expect(await runToolLimitFor("run-2")).toBeUndefined();
  });

  it("still limits the run when its Redis note is gone, reading the limit back from the run's row", async () => {
    rows.byId.set("run-1", { metadata: { startedByPerson: true } });
    expect(await recordRunToolLimit("run-1", limit)).toBe(true);
    expect(rows.byId.get("run-1")?.metadata).toMatchObject({ startedByPerson: true });
    expect(JSON.stringify(rows.byId.get("run-1"))).not.toContain("web-search");
    await markRunToolLimit("run-1", limit);
    store.clear(); // evicted, flushed or expired
    expect(await runToolLimitFor("run-1")).toEqual(limit);
    // Noted again: the next call does not read the row.
    const reads = rows.reads;
    expect(await runToolLimitFor("run-1")).toEqual(limit);
    expect(rows.reads).toBe(reads);
  });

  it("reads a run whose row has no limit as unlimited, and reads that row only once", async () => {
    rows.byId.set("run-1", { metadata: null });
    expect(await runToolLimitFor("run-1")).toBeUndefined();
    expect(await runToolLimitFor("run-1")).toBeUndefined();
    expect(rows.reads).toBe(1);
    // A later limited run of the session replaces that note.
    await markRunToolLimit("run-1", limit);
    expect(await runToolLimitFor("run-1")).toEqual(limit);
  });

  it("throws when the row cannot be read or holds a limit it cannot open, rather than read as no limit", async () => {
    rows.down = true;
    await expect(runToolLimitFor("run-1")).rejects.toThrow("db down");
    rows.down = false;
    rows.byId.set("run-1", { metadata: { runToolLimit: JSON.stringify(limit) } });
    await expect(runToolLimitFor("run-1")).rejects.toThrow(/cannot be read/);
    // Moved from another session's row.
    rows.byId.set("run-2", { metadata: {} });
    await recordRunToolLimit("run-2", limit);
    rows.byId.set("run-3", rows.byId.get("run-2")!);
    await expect(runToolLimitFor("run-3")).rejects.toThrow(/cannot be read/);
  });

  it("never replaces a limit noted meanwhile with \"no limit\"", async () => {
    // An unlimited run's call finds no note and a row with no limit; before it notes that, a limited
    // run of the same session starts and notes its limit.
    rows.byId.set("run-1", { metadata: null });
    let raced = false;
    redis.beforeSet = () => {
      if (raced) return;
      raced = true;
      store.set("sealed:run-tool-limit:run-1", "limit-noted-meanwhile");
    };
    await runToolLimitFor("run-1");
    expect(store.get("sealed:run-tool-limit:run-1")).toBe("limit-noted-meanwhile");
  });

  it("has no row to keep a limit on for a session that has none", async () => {
    expect(await recordRunToolLimit("run-9", limit)).toBe(false);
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
