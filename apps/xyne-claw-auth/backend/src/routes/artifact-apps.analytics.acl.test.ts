/**
 * Apps analytics counts agent runs a caller may count, through the real ACL backstop: their own,
 * every run of the apps they own (whoever started it), or the org's for an agent admin. Org 1,
 * workspace ws-1: OWNER owns app-1, PEER uses it and owns nothing, ADMIN is an agent admin.
 */
import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ admins: new Set<string>() }));

vi.mock("../db.js", async () => {
  const { memoryDb } = await import("../acl/memory-db.testkit.js");
  return { prisma: memoryDb({}).client };
});
vi.mock("../middleware/agent-acl.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isAgentAdmin: vi.fn(async (userId: string, orgId: string) => state.admins.has(`${orgId}|${userId}`)),
}));
vi.mock("../lib/spaces-db.js", () => ({ getWorkspaceIdForUser: vi.fn(async () => "ws-1"), requestWorkspaceHint: vi.fn(() => undefined) }));
vi.mock("../services/storageService.js", () => ({ gcsService: {} }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }) }));

const { prisma } = await import("../db.js");
const { runAs } = await import("../acl/principal.js");
type Principal = import("../acl/principal.js").Principal;
const { artifactAppsRouter } = await import("./artifact-apps.js");

type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> } };
const layer = (artifactAppsRouter as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === "/analytics" && l.route.methods["get"]);
const analytics = layer!.route!.stack.at(-1)!.handle as (req: Request, res: Response) => Promise<void>;

const ORG = "org-1";
const person = (userId: string): Principal => ({ kind: "user", userId, ids: [userId], orgId: ORG });
let calls = 0;
async function agentRunsSeenBy(userId: string): Promise<number> {
  // A distinct `days` each time: the handler caches per requester and range.
  const days = ["7", "30", "90"][calls++ % 3]!;
  const res = { statusCode: 200, body: undefined as any, status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; } };
  const req = { headers: { "x-user-id": userId }, query: { days }, params: {}, body: {} } as unknown as Request;
  await runAs(person(userId), () => analytics(req, res as unknown as Response));
  expect(res.statusCode).toBe(200);
  return res.body.period.agentRuns.total;
}

beforeEach(() => {
  calls = 0;
  state.admins = new Set([`${ORG}|admin`]);
});

describe("GET /analytics agent runs", () => {
  it("the owner counts every run of their app; another user only their own; an agent admin the org's", async () => {
    const now = new Date();
    // Seed through each person's own scope, as the rows are written in production.
    await runAs(person("owner"), () => prisma.artifactApp.create({ data: { id: "app-1", workspaceId: "ws-1", orgId: ORG, ownerUserId: "owner", title: "A", visibility: "WORKSPACE", isArchived: false, createdAt: now, updatedAt: now } as never }));
    for (const [userId, sessionId] of [["owner", "s-o"], ["peer", "s-p1"], ["peer", "s-p2"]] as const) {
      await runAs(person(userId), async () => {
        await prisma.artifactAppAgentRun.create({ data: { appId: "app-1", workspaceId: "ws-1", userId, orgId: ORG, status: "completed", sessionId, createdAt: now } as never });
        await prisma.agentRun.create({ data: { sessionId, userId, orgId: ORG, agentSlug: "app-agent", status: "completed", task: "t" } as never });
      });
    }
    expect(await agentRunsSeenBy("owner")).toBe(3);
    expect(await agentRunsSeenBy("peer")).toBe(2);
    expect(await agentRunsSeenBy("other")).toBe(0);
    expect(await agentRunsSeenBy("admin")).toBe(3);
  });
});
