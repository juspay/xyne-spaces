import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  collapseDuplicates,
  clusterDuplicateLinks,
  configuredBanks,
  httpStore,
  runNightlyMemoryHygiene,
  type DuplicateLinkRow,
} from "./memoryHygieneService.js";

function link(
  fromUnitId: string,
  toUnitId: string,
  overrides: Partial<DuplicateLinkRow> = {},
): DuplicateLinkRow {
  return {
    fromUnitId,
    toUnitId,
    linkType: "semantic",
    weight: 0.99,
    fromFactType: "world",
    toFactType: "world",
    fromCreatedAt: "2026-07-20T02:00:00.000Z",
    toCreatedAt: "2026-07-20T03:00:00.000Z",
    ...overrides,
  };
}

describe("clusterDuplicateLinks", () => {
  it("builds transitive clusters and keeps the oldest fact as canonical", () => {
    const clusters = clusterDuplicateLinks([
      link("newest", "middle", {
        fromCreatedAt: "2026-07-20T03:00:00.000Z",
        toCreatedAt: "2026-07-20T02:00:00.000Z",
      }),
      link("middle", "oldest", {
        fromCreatedAt: "2026-07-20T02:00:00.000Z",
        toCreatedAt: "2026-07-20T01:00:00.000Z",
      }),
    ]);

    expect(clusters).toEqual([
      { canonical: "oldest", dups: ["middle", "newest"], size: 3 },
    ]);
  });

  it("returns separate connected components ordered by largest first", () => {
    const clusters = clusterDuplicateLinks([
      link("a", "b"),
      link("x", "y"),
      link("y", "z", {
        fromCreatedAt: "2026-07-20T03:00:00.000Z",
        toCreatedAt: "2026-07-20T04:00:00.000Z",
      }),
    ]);

    expect(clusters.map((cluster) => cluster.size)).toEqual([3, 2]);
    expect(clusters[0]).toEqual({ canonical: "x", dups: ["y", "z"], size: 3 });
  });

  it("ignores weak, non-semantic, and observation links", () => {
    const clusters = clusterDuplicateLinks([
      link("weak-a", "weak-b", { weight: 0.9899 }),
      link("causal-a", "causal-b", { linkType: "causal", weight: 1 }),
      link("fact", "observation", { toFactType: "observation", weight: 1 }),
    ]);

    expect(clusters).toEqual([]);
  });

  it("uses the configured threshold and a deterministic id tie-break", () => {
    const sameTime = "2026-07-20T02:00:00.000Z";
    const clusters = clusterDuplicateLinks([
      link("b", "a", {
        weight: 0.995,
        fromCreatedAt: sameTime,
        toCreatedAt: sameTime,
      }),
    ], 0.995);

    expect(clusters).toEqual([{ canonical: "a", dups: ["b"], size: 2 }]);
  });
});

const ENV = ["MEMORY_HYGIENE_BANK_ALLOWLIST", "HINDSIGHT_URL", "HINDSIGHT_API_KEY"] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const conn = { url: "http://hindsight.test/", tenant: "default", apiKey: "token" };
const BANK = "org:o1:agent:a1";

function json(body: unknown) {
  return { ok: true, status: 200, json: async () => body };
}

function hygieneFetch(links: unknown[], ingest = 0) {
  return vi.fn(async (url: string, init?: { method?: string }) => {
    if (init?.method === "PATCH") return { ok: true, status: 200 };
    if (url.includes("/active-ingest")) return json({ count: ingest });
    if (url.includes("/duplicate-links")) return json({ links });
    if (url.includes("/fact-counts")) return json({ totalFacts: 12, added24h: 3 });
    return { ok: false, status: 404 };
  });
}

describe("configuredBanks", () => {
  it("never includes a personal bank, even when the allowlist names it", () => {
    process.env["MEMORY_HYGIENE_BANK_ALLOWLIST"] = `org:o1:user:u1,${BANK}`;
    expect(configuredBanks()).toEqual([BANK]);
  });

  it("is empty when unset", () => {
    expect(configuredBanks()).toEqual([]);
  });
});

describe("hygiene store", () => {
  it("reads the three hygiene routes with the bank id and the auth header", async () => {
    const fetchMock = hygieneFetch([link("old", "new", { weight: 0.995 })]);
    vi.stubGlobal("fetch", fetchMock);
    const store = httpStore(conn);

    expect(await store.countActiveIngestOperations(BANK)).toBe(0);
    expect(await store.loadDuplicateLinks(BANK)).toHaveLength(1);
    expect(await store.loadNoveltyReport(BANK)).toEqual({ totalFacts: 12, added24h: 3 });

    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      "http://hindsight.test/ext/xyne/hygiene/active-ingest?bank_id=org%3Ao1%3Aagent%3Aa1",
      "http://hindsight.test/ext/xyne/hygiene/duplicate-links?bank_id=org%3Ao1%3Aagent%3Aa1&min_weight=0.99",
      "http://hindsight.test/ext/xyne/hygiene/fact-counts?bank_id=org%3Ao1%3Aagent%3Aa1",
    ]);
    for (const call of fetchMock.mock.calls) {
      expect((call[1] as { headers: Record<string, string> }).headers["Authorization"]).toBe("Bearer token");
    }
  });

  it("errors carry the status only", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 500, text: async () => "private body" })));
    const err = (await httpStore(conn).loadDuplicateLinks(BANK).catch((e: unknown) => e)) as Error;
    expect(err.message).toBe("Hindsight hygiene duplicate-links 500: request failed");
  });
});

describe("collapseDuplicates", () => {
  it("skips the bank while a large ingest is active", async () => {
    const fetchMock = hygieneFetch([link("old", "new")], 51);
    vi.stubGlobal("fetch", fetchMock);

    await expect(collapseDuplicates(httpStore(conn), BANK, 100)).resolves.toEqual({ collapsed: 0, attempted: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("invalidates every duplicate but the oldest", async () => {
    const fetchMock = hygieneFetch([link("old", "new", { fromCreatedAt: "2026-07-20T01:00:00.000Z", toCreatedAt: "2026-07-20T02:00:00.000Z" })]);
    vi.stubGlobal("fetch", fetchMock);

    await expect(collapseDuplicates(httpStore(conn), BANK, 100)).resolves.toEqual({ collapsed: 1, attempted: 1 });
    const patch = fetchMock.mock.calls.find((c) => (c[1] as { method?: string })?.method === "PATCH");
    expect(patch?.[0]).toBe("http://hindsight.test/v1/default/banks/org%3Ao1%3Aagent%3Aa1/memories/new");
  });

  it("aborts after 25 consecutive invalidation failures", async () => {
    const links = Array.from({ length: 30 }, (_, index) => link("canonical", `duplicate-${index}`, {
      fromCreatedAt: "2026-07-20T01:00:00.000Z",
      toCreatedAt: `2026-07-20T02:${String(index).padStart(2, "0")}:00.000Z`,
    }));
    const routes = hygieneFetch(links);
    const fetchMock = vi.fn(async (url: string, init?: { method?: string }) => {
      if (init?.method === "PATCH") throw new Error("PATCH route unavailable");
      return routes(url, init);
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(collapseDuplicates(httpStore(conn), BANK, 2_000))
      .resolves.toEqual({ collapsed: 0, attempted: 25 });
    expect(fetchMock.mock.calls.filter((c) => (c[1] as { method?: string })?.method === "PATCH")).toHaveLength(25);
  });
});

describe("runNightlyMemoryHygiene", () => {
  it("reads each allowlisted bank through the hygiene routes", async () => {
    process.env["MEMORY_HYGIENE_BANK_ALLOWLIST"] = BANK;
    process.env["HINDSIGHT_URL"] = "http://hindsight.test";
    const fetchMock = hygieneFetch([]);
    vi.stubGlobal("fetch", fetchMock);

    await runNightlyMemoryHygiene();

    expect(fetchMock.mock.calls.map((c) => String(c[0]).split("?")[0])).toEqual([
      "http://hindsight.test/ext/xyne/hygiene/active-ingest",
      "http://hindsight.test/ext/xyne/hygiene/duplicate-links",
      "http://hindsight.test/ext/xyne/hygiene/fact-counts",
    ]);
  });

  it("does nothing without an allowlist", async () => {
    process.env["HINDSIGHT_URL"] = "http://hindsight.test";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await runNightlyMemoryHygiene();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
