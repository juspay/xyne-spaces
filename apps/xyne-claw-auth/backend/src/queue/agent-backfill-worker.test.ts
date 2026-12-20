import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentBackfillJobData } from "./agent-backfill-queue.js";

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

  it("skips a job queued before orgId/requestedBy were required, without throwing", async () => {
    const old = [
      { agentSlug: "helper", from: "2026-12-01", to: "2026-12-02" },
      { agentSlug: "helper", from: "2026-12-01", to: "2026-12-02", requestedBy: "u1" },
      { orgId: "org-1", agentSlug: "helper", from: "2026-12-01", to: "2026-12-02" },
    ];
    for (const data of old) {
      await expect(runAgentBackfillJob({ id: "old", data: data as AgentBackfillJobData })).resolves.toEqual({ skipped: true });
    }
    expect(backfillBatches).not.toHaveBeenCalled();
  });
});
