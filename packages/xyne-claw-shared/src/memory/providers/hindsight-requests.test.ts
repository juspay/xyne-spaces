import { afterEach, describe, expect, it, vi } from "vitest";
import { HindsightProvider } from "./hindsight.js";
import { HindsightRequestError } from "../errors.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function okJson(body: unknown) {
  return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
}

function retainBody(fetchMock: ReturnType<typeof vi.fn>, call = 0): Record<string, unknown> {
  const init = fetchMock.mock.calls[call]?.[1] as { body: string };
  return JSON.parse(init.body) as Record<string, unknown>;
}

describe("retain", () => {
  it("queues by default and waits only when asked to", async () => {
    const fetchMock = vi.fn().mockResolvedValue(okJson({ memories: [{ id: "m1", text: "a" }] }));
    vi.stubGlobal("fetch", fetchMock);
    const provider = new HindsightProvider({ url: "http://hindsight.test" });

    const out = await provider.retain("org:o1:agent:a1", [{ content: "a" }]);
    await provider.retain("org:o1:agent:a1", [{ content: "b" }], { waitForIndex: true });

    expect(out).toEqual([{ id: "m1", content: "a", tags: [] }]);
    expect(retainBody(fetchMock, 0)["async"]).toBe(true);
    expect(retainBody(fetchMock, 1)["async"]).toBe(false);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("http://hindsight.test/v1/default/banks/org:o1:agent:a1/memories");
  });
});

describe("ensureBank", () => {
  it("accepts stored tuning whose keys come back in another order", async () => {
    const stored = {
      enable_observations: true,
      retain_strategies: { s: { retain_chunk_size: 8000, retain_extraction_mode: "chunks" } },
    };
    const fetchMock = vi.fn(async (_url: string, init?: { method?: string }) =>
      init?.method === "GET" ? okJson({ overrides: stored }) : okJson({}),
    );
    vi.stubGlobal("fetch", fetchMock);
    const provider = new HindsightProvider({ url: "http://hindsight.test" });
    const opts = {
      enableObservations: true,
      retainStrategies: { s: { retain_extraction_mode: "chunks", retain_chunk_size: 8000 } },
    };

    await provider.ensureBank("org:o1:user:u1", opts);
    await provider.ensureBank("org:o1:user:u1", opts);

    const calls = fetchMock.mock.calls.map(([url, init]) => `${init?.method} ${url}`);
    expect(calls).toEqual([
      "GET http://hindsight.test/v1/default/banks/org:o1:user:u1",
      "PATCH http://hindsight.test/v1/default/banks/org:o1:user:u1/config",
      "GET http://hindsight.test/v1/default/banks/org:o1:user:u1/config",
    ]);
  });
});

describe("error bodies stay out of errors", () => {
  const BODY = "detail: the stored memory text that must never travel";

  function failing(status: number) {
    return vi.fn().mockResolvedValue({
      ok: false,
      status,
      text: async () => BODY,
      json: async () => ({ detail: BODY }),
      body: { cancel: async () => undefined },
    });
  }

  const ops: Array<[string, (p: HindsightProvider) => Promise<unknown>]> = [
    ["retain", (p) => p.retain("bank", [{ content: "x" }])],
    ["recall", (p) => p.recall("bank", "q")],
    ["list", (p) => p.listMemories("bank")],
    ["get", (p) => p.getMemory("bank", "m1")],
    ["invalidate", (p) => p.deleteMemory("bank", "m1")],
    ["list (sweepDelete)", (p) => p.deleteByTag("bank", "user:u1")],
    ["getEntityGraph", (p) => p.getEntityGraph("bank")],
    ["consolidate", (p) => p.consolidate("bank")],
    ["getMemoryGraph", (p) => p.getMemoryGraph("bank")],
    ["reflect", (p) => p.reflect("bank", "q")],
  ];

  it.each(ops)("%s carries the status code and a fixed message only", async (op, call) => {
    vi.stubGlobal("fetch", failing(502));
    const err = await call(new HindsightProvider({ url: "http://h.test" })).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(HindsightRequestError);
    expect((err as HindsightRequestError).status).toBe(502);
    expect((err as Error).message).toBe(`Hindsight ${op} 502: request failed`);
    expect((err as Error).message).not.toContain("stored memory text");
  });

  it("still recognises the observation refusal without echoing it", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => "Memory 'obs-1' is an observation; only world/experience facts can be curated.",
    }));
    const err = (await new HindsightProvider({ url: "http://h.test" })
      .deleteMemory("bank", "obs-1")
      .catch((e: unknown) => e)) as Error;

    expect(err.message).toMatch(/^HINDSIGHT_DERIVED_OBSERVATION:/);
    expect(err.message).not.toContain("obs-1");
  });
});
