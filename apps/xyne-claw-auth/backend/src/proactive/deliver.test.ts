import { expect, it, vi } from "vitest";

const dispatch = vi.hoisted(() => vi.fn(async (_run: Record<string, unknown>) => ({ kind: "dispatched" as const, sessionId: "s1" })));
vi.mock("../surfaces/messaging/busy.js", () => ({ dispatchOrQueueChannelRun: dispatch }));
vi.mock("./config.js", () => ({ PROACTIVE: { cloudWindowMs: 60_000, activeChatMs: 60_000 } }));
vi.mock("../db.js", () => ({
  prisma: {
    agent: { findUnique: async () => ({ id: "a1", slug: "helper", orgId: "org-1", enabled: true }) },
    surfaceAgent: { findMany: async () => [{ surfaceId: "sf", surfaceTenantId: "t1" }] },
    connectedSurface: { findMany: async () => [{ id: "acc", surfaceId: "sf", surfaceTenantId: "t1", orgId: "org-1", surface: { key: "whatsapp-cloud" } }] },
    userSurfaceIdentity: { findFirst: async () => ({ surfaceUserId: "919", lastSeenAt: new Date() }) },
  },
}));

const { deliverNudge } = await import("./deliver.js");

it("starts a nudge's run without saying the person started it", async () => {
  expect(await deliverNudge({ userId: "u1", agentId: "a1", task: "New mail", idempotencyKey: "n1", now: new Date() })).toMatchObject({ ok: true, sessionId: "s1" });
  expect(dispatch.mock.lastCall![0]).toMatchObject({ userId: "u1", eventType: "DIRECT_MESSAGE" });
  expect(dispatch.mock.lastCall![0]).not.toHaveProperty("startedByPerson");
});
