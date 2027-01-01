/** A former member's runs are ended in the org they ran in, not in the (no) org the person acts in now. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ findMany: vi.fn(), storedRun: vi.fn(), free: vi.fn(), cancelRun: vi.fn(), finalize: vi.fn() }));
const as = async () => (await import("../acl/principal.js")).currentPrincipal();
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../db.js", () => ({ prisma: { agentRun: { findMany: m.findMany } } }));
vi.mock("../acl/identity.js", () => ({
  userPrincipalIn: async (userId: string, orgId: string) => ({ kind: "user", userId, ids: [userId, `spaces-${userId}`], orgId }),
  storedRun: m.storedRun,
}));
vi.mock("../lib/run-control.js", () => ({ cancelRun: m.cancelRun }));
vi.mock("../routes/webhook.js", () => ({ freeConversationOf: m.free }));
vi.mock("./orphan-run-finalizer.js", () => ({ finalizeOrphanedRun: m.finalize }));

const { closeRunOfFormerMember, endRunsOfFormerMember } = await import("./ended-membership.js");
const { runAs } = await import("../acl/principal.js");

let closedAs: unknown[];
beforeEach(() => {
  vi.resetAllMocks();
  closedAs = [];
  m.cancelRun.mockResolvedValue({ status: 200, body: { status: "cancelled" } });
  m.free.mockImplementation(async (_run: unknown, end: () => Promise<unknown>) => void (await end()));
  m.finalize.mockImplementation(async (run: { sessionId: string }) => {
    closedAs.push([run.sessionId, ((await as()) as { orgId?: string }).orgId]);
    return true;
  });
});

describe("endRunsOfFormerMember", () => {
  it("stops and closes their running runs in the org, going on after one that fails", async () => {
    m.findMany.mockResolvedValue([{ sessionId: "s1", agentSlug: "a", userId: "u" }, { sessionId: "s2", agentSlug: "a", userId: "u" }]);
    m.cancelRun.mockRejectedValueOnce(new Error("down"));
    await endRunsOfFormerMember("u", "org-1");
    expect(m.findMany.mock.calls[0]![0].where).toEqual({ userId: { in: ["u", "spaces-u"] }, orgId: "org-1", status: "running" });
    expect(m.cancelRun.mock.calls.map(([id]) => id)).toEqual(["s1", "s2"]);
    expect(closedAs).toEqual([["s2", "org-1"]]);
    expect(m.free).not.toHaveBeenCalled();
  });

  it("frees the conversation of a run the runtime no longer knows", async () => {
    const run = { sessionId: "s1", agentSlug: "a", userId: "u", conversationId: "c1" };
    m.findMany.mockResolvedValue([run]);
    m.cancelRun.mockResolvedValue({ status: 200, body: { status: "not_running" } });
    await endRunsOfFormerMember("u", "org-1");
    expect(m.free).toHaveBeenCalledWith(run, expect.any(Function));
    expect(closedAs).toEqual([["s1", "org-1"]]);
    // No answer from the runtime: the run may still be going, and frees its conversation when it ends.
    m.cancelRun.mockResolvedValue({ status: 502, body: { success: false } });
    await endRunsOfFormerMember("u", "org-1");
    expect(m.free).toHaveBeenCalledTimes(1);
    expect(closedAs).toHaveLength(2);
  });
});

describe("closeRunOfFormerMember", () => {
  const run = (more: object) => ({ kind: "run" as const, userId: "u", ids: ["u"], sessionId: "s1", agentSlug: "a", ...more });

  it("closes the run in the org its row names once its person acts in none", async () => {
    m.storedRun.mockResolvedValue({ userId: "u", orgId: "org-1", agentSlug: "a" });
    expect(await runAs(run({}) as never, () => closeRunOfFormerMember("s1"))).toBe(true);
    expect(closedAs).toEqual([["s1", "org-1"]]);
  });

  it("leaves a member's run, an agent's own run and another person's run alone", async () => {
    m.storedRun.mockResolvedValue({ userId: "someone-else", orgId: "org-1", agentSlug: "a" });
    for (const p of [run({ orgId: "org-1" }), run({ userId: "agent", ids: ["agent"] }), run({})]) {
      expect(await runAs(p as never, () => closeRunOfFormerMember("s1"))).toBe(false);
    }
    expect(m.finalize).not.toHaveBeenCalled();
  });
});
