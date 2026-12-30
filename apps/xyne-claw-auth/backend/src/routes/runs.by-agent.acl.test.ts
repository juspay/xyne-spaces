/**
 * GET /internal/runs/by-agent/:slug lists the asking person's own runs of the agent, and other
 * people's that used no one's own credentials; of a digital twin, only the person's own.
 */
import type { NextFunction, Request, Response } from "express";
import { beforeEach, expect, it, vi } from "vitest";

const { memoryDb } = await import("../acl/memory-db.testkit.js");
const { enterAs } = await import("../acl/principal.js");
const slugs = ["helper", "digital-twin"];
const run = (agentSlug: string, userId: string, usedUserToken: boolean) => ({
  id: `${agentSlug}-${userId}-${usedUserToken}`, sessionId: `${userId}-${usedUserToken}`, agentSlug, userId, usedUserToken, orgId: "org-1", startedAt: new Date(), task: "t",
});
const db = memoryDb({
  Agent: slugs.map((slug) => ({ id: slug, slug, name: slug, orgId: "org-1" })),
  AgentRun: slugs.flatMap((slug) => [run(slug, "me", true), run(slug, "me", false), run(slug, "other", true), run(slug, "other", false)]),
  User: [],
});
vi.mock("../db.js", () => ({ prisma: db.client }));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
vi.mock("../lib/users-jit.js", async (original) => ({ ...(await original<object>()), userIdAliasesFor: async (id: string) => [id] }));
vi.mock("../acl/guard.js", async (original) => ({ ...(await original<object>()), guard: () => (_q: unknown, _s: unknown, next: () => void) => next() }));
vi.mock("../middleware/require-auth.js", async (original) => ({
  ...(await original<object>()),
  requireAgentRun: (req: Request, _res: Response, next: NextFunction) =>
    enterAs(req, { kind: "run", userId: "me", ids: ["me"], orgId: "org-1", sessionId: "s", agentSlug: "asker" }, next),
}));
const { runsInternalRouter } = await import("./runs.js");

async function sessions(slug: string): Promise<string[]> {
  const body = await new Promise<{ data: { runs: Array<{ sessionId: string }> } }>((resolve, reject) => {
    const url = `/by-agent/${slug}`;
    const req = { method: "GET", url, originalUrl: url, path: url, query: {}, params: {}, headers: { "x-user-id": "me" } };
    const res = { status: () => res, json: resolve };
    runsInternalRouter(req as unknown as Request, res as unknown as Response, (err?: unknown) => reject(err ?? new Error("no route")));
  });
  return body.data.runs.map((r) => r.sessionId).sort();
}

beforeEach(() => vi.clearAllMocks());

it("leaves out other people's runs on their own credentials", async () => {
  expect(await sessions("helper")).toEqual(["me-false", "me-true", "other-false"]);
});

it("lists only the person's own runs of a digital twin", async () => {
  expect(await sessions("digital-twin")).toEqual(["me-false", "me-true"]);
});
