import { beforeEach, describe, expect, it, vi } from "vitest";

/** A queued message starts, when its turn comes, through the real run-start check (run-control.ts runFor). */

const m = vi.hoisted(() => ({ startRun: vi.fn(), users: {} as Record<string, string> }));
vi.mock("../config.js", () => ({ CONFIG: { xyneClawUrl: "http://claw.local" } }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../db.js", () => ({
  prisma: { user: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (m.users[where.id] ? { orgId: m.users[where.id] } : null)) } },
}));
vi.mock("./users-jit.js", () => ({ userIdAliasesFor: vi.fn(async (id: string) => [id]) }));
vi.mock("./start-run.js", () => ({ startRun: m.startRun, prepareRun: vi.fn(), persistRunStart: vi.fn() }));
vi.mock("./claw-fetch.js", () => ({ fetchClawRunWithRetry: vi.fn() }));
vi.mock("./data-plane.js", () => ({ cancelDataPlaneRun: vi.fn() }));
vi.mock("./run-bridge.js", () => ({ armHeadlessFinalizeCheck: vi.fn(), isScheduledOrAutomationEvent: () => false, postBrokenSseTerminalCallback: vi.fn() }));

const { currentPrincipal, runAs } = await import("../acl/principal.js");
const { queuedPrincipal } = await import("./queued-principal.js");
const { runFor } = await import("./run-control.js");
type QueuedMessage = import("./message-queue.js").QueuedMessage;

const message = (over: Partial<QueuedMessage>): QueuedMessage => ({
  eventId: "evt-1", conversationId: "conv", channelId: "chan", userId: "user-b", agentSlug: "helper", orgId: "org-1", task: "go", eventType: "x", ts: 1, ...over,
});
const finishing = { kind: "run" as const, userId: "user-a", ids: ["user-a"], orgId: "org-1", sessionId: "s-a", agentSlug: "helper" };
/** What the drain does, inside the finishing run's callback. */
const drain = (next: QueuedMessage, userId: string) =>
  runAs(finishing, async () => runAs(await queuedPrincipal(next), () => runFor({ task: next.task, agentSlug: next.agentSlug }, { userId })));

beforeEach(() => {
  m.users = { "user-a": "org-1", "user-b": "org-1", owner: "org-1" };
  m.startRun.mockReset().mockImplementation(async () => ({ ok: true, sessionId: "started", as: currentPrincipal() }));
});

describe("a queued message, once A's run finishes", () => {
  it("starts B's message as B", async () => {
    expect(await drain(message({}), "user-b")).toMatchObject({ ok: true, as: { kind: "user", userId: "user-b", orgId: "org-1" } });
  });

  it("starts the agent's own automation as that agent, in its org and workspace", async () => {
    expect(await drain(message({ userId: "agent", workspaceId: "ws-1", eventType: "automation" }), "agent"))
      .toMatchObject({ ok: true, as: { kind: "run", userId: "agent", agentSlug: "helper", orgId: "org-1", workspaceId: "ws-1" } });
  });

  it("starts a twin's message as the twin's owner", async () => {
    const next = message({ dispatchPayload: { userId: "owner" }, sessionContext: {} });
    expect(await drain(next, "owner")).toMatchObject({ ok: true, as: { kind: "user", userId: "owner" } });
  });

  it("refuses an agent's own run that names no org", async () => {
    const { orgId: _none, ...next } = message({ userId: "agent" });
    await expect(queuedPrincipal(next)).rejects.toThrow(/names no org/);
  });
});
