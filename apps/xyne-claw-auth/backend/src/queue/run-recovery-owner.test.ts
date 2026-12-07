/**
 * A recovered run acts for the owner on its AgentRun row, never for whoever
 * the stored dispatch payload says.
 *
 * The payload is a blob written when the run first started. Reading identity
 * out of it let whatever wrote it into Redis decide who the retry acts as — and
 * the lock-contention path then copied that into a QueuedMessage's top-level
 * userId, where everything downstream treated it as trusted.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const findRun = vi.fn();

vi.mock("bullmq", () => ({ Queue: class {}, Worker: class {} }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({ get: vi.fn(), set: vi.fn(), del: vi.fn() }) } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../config.js", () => ({ CONFIG: { runRecoveryMaxRetries: 3, runRecoveryTimeoutMs: 1000, runRecoveryBackoffMs: 100 } }));
vi.mock("../lib/spaces-api.js", () => ({ spacesAppFetch: vi.fn() }));
vi.mock("../lib/message-queue.js", () => ({ enqueueMessage: vi.fn() }));
vi.mock("../lib/notice-format.js", () => ({ systemNote: (s: string) => s }));
vi.mock("./run-execution-queue.js", () => ({ isRunWaitingInQueue: vi.fn() }));
vi.mock("../lib/run-control.js", () => ({ runFor: vi.fn() }));
vi.mock("../repositories/agentRunRepository.js", () => ({
  agentRunRepository: { findBySessionId: (...a: unknown[]) => findRun(...a) },
}));

const { recoveryOwner } = await import("./run-recovery-worker.js");

/** Only the fields recoveryOwner reads; the payload identity is the bait. */
const state = () =>
  ({
    rootSessionId: "root-1",
    // A recovered run is on its Nth session by now; the owner must still be
    // looked up by the ROOT, which is the session the AgentRun row was written
    // against.
    activeSessionId: "active-9",
    dispatchPayload: { userId: "u-PAYLOAD", orgId: "org-PAYLOAD" },
  }) as never;

beforeEach(() => findRun.mockReset());

describe("recoveryOwner", () => {
  it("takes the owner from the run row, ignoring what the payload claims", async () => {
    findRun.mockResolvedValue({ userId: "u-ROW", orgId: "org-ROW" });
    await expect(recoveryOwner(state())).resolves.toEqual({ ok: true, userId: "u-ROW", orgId: "org-ROW" });
  });

  it("looks the row up by the ROOT session, not the active one", async () => {
    findRun.mockResolvedValue({ userId: "u", orgId: "o" });
    await recoveryOwner(state());
    expect(findRun).toHaveBeenCalledWith("root-1");
  });

  it("refuses when the row is MISSING, and says so differently", async () => {
    findRun.mockResolvedValue(null);
    const r = await recoveryOwner(state());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("no run row for the recovered session");
  });

  it.each([
    ["no user", { userId: "", orgId: "o" }],
    ["no org", { userId: "u", orgId: "" }],
    ["neither", { userId: "", orgId: "" }],
  ])("refuses a row with %s", async (_label, row) => {
    findRun.mockResolvedValue(row);
    const r = await recoveryOwner(state());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe("the recovered run has no owner");
  });

  it("refuses every way the owner can be unavailable, and never leaks the payload's identity", async () => {
    const cases: Array<[string, () => void, string]> = [
      // A lookup FAILURE is an unknown owner, not an absent one — the two are
      // told apart so the reason says which.
      ["lookup throws", () => findRun.mockImplementation(() => { throw new Error("db down"); }), "owner lookup failed: db down"],
      ["row missing", () => findRun.mockResolvedValue(null), "no run row for the recovered session"],
      ["row has no owner", () => findRun.mockResolvedValue({ userId: "", orgId: "" }), "the recovered run has no owner"],
    ];
    for (const [, setup, reason] of cases) {
      findRun.mockReset();
      setup();
      const r = await recoveryOwner(state());
      expect(r).toEqual({ ok: false, reason });
      expect(JSON.stringify(r)).not.toContain("PAYLOAD");
    }
  });
});
