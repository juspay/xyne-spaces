import { beforeEach, describe, expect, it, vi } from "vitest";

const backfillBatches = vi.fn(async () => ({ batchesCreated: 1 }));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({}) } }));
vi.mock("../services/memoryCronService.js", () => ({ backfillBatches }));
vi.mock("../acl/policies/agent-run.js", () => ({ agentView: async () => true }));
vi.mock("../acl/identity.js", () => ({
  userPrincipal: async (userId: string, orgId: string) => ({ kind: "user", userId, ids: [userId], orgId }),
}));

const { runAgentBackfillJob } = await import("./agent-backfill-worker.js");

beforeEach(() => backfillBatches.mockClear());

describe("agent backfill worker", () => {
  it("runs a job that names its org and requester", async () => {
    const out = await runAgentBackfillJob({ id: "j1", data: { orgId: "org-1", agentSlug: "helper", from: "2026-12-01", to: "2026-12-02", requestedBy: "u1" } });
    expect(out).toEqual({ batchesCreated: 1 });
    expect(backfillBatches).toHaveBeenCalledWith("org-1", "helper", { from: "2026-12-01", to: "2026-12-02" });
  });
});
