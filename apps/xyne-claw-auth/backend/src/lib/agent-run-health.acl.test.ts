/**
 * The monitor's run detail, through the real backstop: an editor of agent "helper" (the route's
 * agentView grant) sees a run's delegated child runs of other agents as metadata, their text only
 * when it's theirs, and no one else's runs.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../db.js", async () => {
  const { memoryDb } = await import("../acl/memory-db.testkit.js");
  const t0 = new Date("2026-12-01T10:00:00Z");
  return {
    prisma: memoryDb({
      User: [{ id: "user-a", name: "A", email: "a@example.com" }],
      AgentRun: [
        { id: "r1", sessionId: "sess-a", userId: "user-a", orgId: "org-1", agentSlug: "helper", status: "completed", task: "A's task", startedAt: t0, completedAt: t0, triggerSource: "chat", parentSessionId: null },
        { id: "r2", sessionId: "sess-child", userId: "user-a", orgId: "org-1", agentSlug: "researcher", status: "completed", task: "child task", startedAt: t0, completedAt: t0, parentSessionId: "sess-a" },
        { id: "r3", sessionId: "sess-unrelated", userId: "user-a", orgId: "org-1", agentSlug: "researcher", status: "completed", task: "other", startedAt: t0, completedAt: t0, parentSessionId: "sess-x" },
      ],
    }).client,
  };
});
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({}) } }));

const { addGrant, runAs } = await import("../acl/principal.js");
const { prisma } = await import("../db.js");
const { agentRunDetail } = await import("./agent-run-health.js");

const editor = { kind: "user" as const, userId: "user-d", ids: ["user-d"], orgId: "org-1" };

describe("agentRunDetail", () => {
  it("lists the run's children of other agents, without their text, and opens no other run", async () => {
    await runAs(editor, async () => {
      addGrant("AgentRun", { orgId: "org-1", agentSlug: "helper" });
      const detail = await agentRunDetail("helper", "org-1", "sess-a", new Set(["user-d"]));
      expect(detail?.children).toEqual([expect.objectContaining({ sessionId: "sess-child", agentSlug: "researcher", task: null })]);
      expect(await prisma.agentRun.findMany({ where: { sessionId: "sess-unrelated" } })).toEqual([]);
    });
  });

  it("opens no children for a run the viewer can't see", async () => {
    await runAs(editor, async () => {
      expect(await agentRunDetail("helper", "org-1", "sess-a", new Set(["user-d"]))).toBeNull();
      expect(await prisma.agentRun.findMany({ where: { parentSessionId: "sess-a" } })).toEqual([]);
    });
  });
});
