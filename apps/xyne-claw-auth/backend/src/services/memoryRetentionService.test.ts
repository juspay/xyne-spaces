import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  agent: { findMany: vi.fn(), findUnique: vi.fn() },
  memoryRecallHit: { findMany: vi.fn() },
}));

vi.mock("../db.js", () => ({ prisma: db }));
vi.mock("../logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  createTraceId: () => "trace",
}));

type RunRetentionSweep = typeof import("./memoryRetentionService.js").runRetentionSweep;
let runRetentionSweep: RunRetentionSweep;

const ENV_KEYS = ["HINDSIGHT_URL", "HINDSIGHT_API_KEY", "MEMORY_RETENTION_ENABLED"] as const;
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

beforeAll(async () => {
  // The provider is built when the module loads.
  process.env["HINDSIGHT_URL"] = "http://hindsight.test";
  process.env["HINDSIGHT_API_KEY"] = "token";
  ({ runRetentionSweep } = await import("./memoryRetentionService.js"));
});

beforeEach(() => {
  process.env["MEMORY_RETENTION_ENABLED"] = "1";
  db.agent.findMany.mockResolvedValue([{ config: { memoryRetention: "on" } }]);
  db.agent.findUnique.mockResolvedValue({ id: "agent-1" });
  db.memoryRecallHit.findMany.mockResolvedValue([]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

afterAll(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

/** One warmup fact (always a retention candidate) in the listed bank, then
 *  `invalidate` answers the PATCH. */
function stubHindsight(invalidate: { status: number; body?: string } = { status: 200 }) {
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "GET") {
      return new Response(
        JSON.stringify({ items: [{ id: "m1", text: "warmup", tags: ["warmup-tuning"], fact_type: "world" }], total: 1 }),
        { status: 200 },
      );
    }
    return new Response(invalidate.body ?? "{}", { status: invalidate.status });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("runRetentionSweep", () => {
  it("sweeps the agent's own bank in its org", async () => {
    const fetchMock = stubHindsight();

    const summary = await runRetentionSweep("org1", "my-agent", { dryRun: false });

    expect(summary.invalidated).toBe(1);
    expect(db.agent.findMany).toHaveBeenCalledWith({ where: { slug: "my-agent", orgId: "org1" }, select: { config: true } });
    expect(db.agent.findUnique).toHaveBeenCalledWith({
      where: { orgId_slug: { orgId: "org1", slug: "my-agent" } },
      select: { id: true },
    });
    const [listUrl] = fetchMock.mock.calls[0]!;
    expect(listUrl).toBe("http://hindsight.test/v1/default/banks/org:org1:agent:agent-1/memories/list?limit=500");
    const [patchUrl, patchInit] = fetchMock.mock.calls[1]!;
    expect(patchUrl).toBe(`http://hindsight.test/v1/default/banks/${encodeURIComponent("org:org1:agent:agent-1")}/memories/m1`);
    expect((patchInit!.headers as Record<string, string>)["Authorization"]).toBe("Bearer token");
  });

  it("reports a failed invalidation by status only", async () => {
    stubHindsight({ status: 500, body: "stored memory text that must not leak" });

    const err = await runRetentionSweep("org1", "my-agent", { dryRun: false }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("Hindsight invalidate 500: request failed");
  });

  it("refuses the digital twin", async () => {
    await expect(runRetentionSweep("org1", "digital-twin", { dryRun: true })).rejects.toThrow(
      "Refusing memory retention sweep for the digital-twin bank",
    );
  });
});
