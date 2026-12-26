import { afterEach, expect, it, vi } from "vitest";

/** The sweep finds every org's abandoned runs and fails each over as its own person. */
const { memoryDb } = await import("../acl/memory-db.testkit.js");
const old = new Date(Date.now() - 60_000);
const run = (n: number) => ({ id: `r${n}`, orgId: `org-${n}`, userId: `u${n}`, status: "queued", createdAt: old, expiresAt: new Date(Date.now() + 1e6), agentSlug: "x", provider: "p" });
const db = memoryDb({
  LocalHarnessRun: [run(1), run(2), run(3), run(4)],
  Organization: [1, 2, 3, 4].map((n) => ({ id: `org-${n}`, status: "ACTIVE" })),
  User: [1, 2, 3, 4].map((n) => ({ id: `u${n}`, orgId: `org-${n}` })),
  OrgMember: [1, 2, 3, 4].map((n) => ({ id: `m${n}`, userId: `u${n}`, orgId: `org-${n}`, leftAt: n === 4 ? old : null })),
});
vi.mock("../db.js", () => ({ prisma: db.client }));
vi.mock("../config.js", () => ({ CONFIG: { localHarnessEnabled: true } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
const seen: unknown[] = [];
vi.mock("../lib/local-harness.js", async () => {
  const { currentPrincipal } = await import("../acl/principal.js");
  return {
    failOverToServerRun: async (r: { id: string }) => {
      const p = currentPrincipal();
      seen.push([r.id, p?.kind === "user" && p.orgId, p?.kind === "user" && p.ids]);
      if (r.id === "r1") throw new Error("no server");
      return true;
    },
    localHarnessProviderLabel: () => "",
    relayResult: vi.fn(),
  };
});
const { initLocalHarnessExpirySweep } = await import("./localHarnessExpiry.js");
afterEach(() => vi.useRealTimers());

// The database has no identity table here, so every alias lookup fails: a run's person is its row's.
// The fourth person is no longer in their org: their run is skipped.
it("fails over each run once as its person, aliases or not, past one that fails", async () => {
  vi.useFakeTimers();
  initLocalHarnessExpirySweep();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(seen).toEqual([["r1", "org-1", ["u1"]], ["r2", "org-2", ["u2"]], ["r3", "org-3", ["u3"]]]);
  expect(db.tables["LocalHarnessRun"]!.map((r) => r["status"])).toEqual(["failing_over", "failing_over", "failing_over", "queued"]);
});
