import { afterEach, expect, it, vi } from "vitest";

/** The sweep finds every org's abandoned runs and fails each over as its own person. */
const { memoryDb } = await import("../acl/memory-db.testkit.js");
const old = new Date(Date.now() - 60_000);
const run = (n: number) => ({ id: `r${n}`, orgId: `org-${n}`, userId: `u${n}`, status: "queued", createdAt: old, expiresAt: new Date(Date.now() + 1e6), agentSlug: "x", provider: "p" });
const db = memoryDb({ LocalHarnessRun: [run(1), run(2), run(3)] });
vi.mock("../db.js", () => ({ prisma: db.client }));
vi.mock("../config.js", () => ({ CONFIG: { localHarnessEnabled: true } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../lib/users-jit.js", () => ({
  userIdAliasesFor: async (id: string) => {
    if (id === "u1") throw new Error("lookup failed");
    return [id];
  },
}));
const seen: unknown[] = [];
vi.mock("../lib/local-harness.js", async () => {
  const { currentPrincipal } = await import("../acl/principal.js");
  return {
    failOverToServerRun: async (r: { id: string }) => {
      const p = currentPrincipal();
      seen.push([r.id, p?.kind === "user" && p.orgId]);
      return true;
    },
    localHarnessProviderLabel: () => "",
    relayResult: vi.fn(),
  };
});
const { initLocalHarnessExpirySweep } = await import("./localHarnessExpiry.js");
afterEach(() => vi.useRealTimers());

it("fails over each run as its person, past one whose person can't be read", async () => {
  vi.useFakeTimers();
  initLocalHarnessExpirySweep();
  await vi.advanceTimersByTimeAsync(15_000);
  expect(seen).toEqual([["r2", "org-2"], ["r3", "org-3"]]);
  expect(db.tables["LocalHarnessRun"]!.map((r) => r["status"])).toEqual(["queued", "failing_over", "failing_over"]);
});
