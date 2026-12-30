import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A retry's row (recovery and capacity retries): written before the retry is dispatched, with
 * the run it retries' binding copied (its root, job, desk canvas and workspace), so a callback
 * that checks the binding (scheduled-jobs.ts isJobRun, acl/policies/runtime.ts canvasRun) passes
 * for the retry as for the original. A run with no row binds its retry to nothing.
 */
const db = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>> }));

vi.mock("../db.js", () => ({
  prisma: {
    agent: { findUnique: vi.fn(async () => null) },
    agentRun: {
      findUnique: vi.fn(async ({ where }: { where: { sessionId: string } }) => db.rows.find((r) => r["sessionId"] === where.sessionId) ?? null),
      findMany: vi.fn(async ({ where }: { where: { sessionId: { in: string[] } } }) => db.rows.filter((r) => where.sessionId.in.includes(r["sessionId"] as string))),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => (db.rows.push(data), data)),
    },
  },
}));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

const { agentRunRepository } = await import("./agentRunRepository.js");

const root = {
  sessionId: "sess-root", userId: "user-a", agentSlug: "desk", orgId: "org-1", triggerSource: "scheduled", task: "t",
  conversationId: "scheduled_job-1_1", scheduledJobId: "job-1", channelId: null, projectId: null, projectName: null, metadata: null,
  rootSessionId: "sess-root", canvasConversationId: "desk-canvas-cv-1", workspaceId: "ws-1",
};

beforeEach(() => {
  db.rows = [{ ...root }];
});

describe("agentRunRepository.startRetry", () => {
  it("copies the run's binding onto the retry's own session and conversation", async () => {
    await agentRunRepository.startRetry("sess-root", "sess-retry-1", "scheduled_job-1_1");
    expect(db.rows.find((r) => r["sessionId"] === "sess-retry-1")).toMatchObject({
      userId: "user-a", orgId: "org-1", agentSlug: "desk", triggerSource: "scheduled",
      conversationId: "scheduled_job-1_1", scheduledJobId: "job-1", rootSessionId: "sess-root",
      canvasConversationId: "desk-canvas-cv-1", workspaceId: "ws-1",
    });
  });

  it("keeps the mark of a run that used its person's own credential, so its thread doesn't share the retry", async () => {
    db.rows = [{ ...root, usedUserToken: true }];
    await agentRunRepository.startRetry("sess-root", "sess-retry-1", "c");
    expect(db.rows.find((r) => r["sessionId"] === "sess-retry-1")?.["usedUserToken"]).toBe(true);
  });

  it("keeps that the person's own message started the run", async () => {
    db.rows = [];
    await agentRunRepository.start({ sessionId: "s1", userId: "user-a", agentSlug: "helper", orgId: "org-1", triggerSource: "spaces", task: "t", conversationId: "c", metadata: { command: "/x" }, startedByPerson: true });
    await agentRunRepository.start({ sessionId: "s2", userId: "user-a", agentSlug: "helper", orgId: "org-1", triggerSource: "chat", task: "t", conversationId: "c", startedByPerson: false });
    await agentRunRepository.startRetry("s1", "s1-retry", "c");
    expect(db.rows.map((r) => r["metadata"])).toEqual([{ command: "/x", startedByPerson: true }, undefined, { command: "/x", startedByPerson: true }]);
  });

  it("keeps the first run as the root of a retry of a retry", async () => {
    await agentRunRepository.startRetry("sess-root", "sess-retry-1", "c");
    await agentRunRepository.startRetry("sess-retry-1", "sess-retry-2", "c");
    expect(db.rows.find((r) => r["sessionId"] === "sess-retry-2")?.["rootSessionId"]).toBe("sess-root");
  });

  it("writes nothing for a run with no row", async () => {
    expect(await agentRunRepository.startRetry("sess-none", "sess-retry-1", "c")).toBeNull();
    expect(db.rows).toHaveLength(1);
  });
});

describe("agentRunRepository.isSameRun", () => {
  it("holds for the attempts of one run", async () => {
    await agentRunRepository.startRetry("sess-root", "sess-retry-1", root.conversationId);
    await agentRunRepository.startRetry("sess-retry-1", "sess-retry-2", root.conversationId);
    expect(await agentRunRepository.isSameRun("sess-retry-2", "sess-root")).toBe(true);
    expect(await agentRunRepository.isSameRun("sess-retry-2", "unknown")).toBe(false);
  });

  it.each([{ userId: "user-b" }, { conversationId: "other" }, { agentSlug: "other" }, { orgId: "org-2" }, { rootSessionId: "s-other" }])("does not hold for %o", async (other) => {
    db.rows.push({ ...root, sessionId: "s-other", ...other });
    expect(await agentRunRepository.isSameRun("s-other", "sess-root")).toBe(false);
  });
});
