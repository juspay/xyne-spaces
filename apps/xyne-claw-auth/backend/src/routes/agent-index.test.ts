import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { HttpError } from "../lib/http.js";

const mocks = vi.hoisted(() => ({ findAgents: vi.fn() }));
vi.mock("../services/agent-index/index.js", () => ({ findAgents: mocks.findAgents }));
vi.mock("../services/usage-patterns/index.js", () => ({}));
vi.mock("../queue/usage-pattern-queue.js", () => ({ enqueueUsagePatternSync: vi.fn() }));
vi.mock("../middleware/agent-acl.js", () => ({ getOrgId: () => "org-1", getRequesterId: () => "user-1" }));
vi.mock("../acl/policies/agent-list.js", () => ({ visibleSlugs: async () => new Set() }));
vi.mock("../acl/guard.js", () => ({ guard: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock("../acl/principal.js", async (importOriginal) => ({ ...(await importOriginal<object>()), principalOf: () => ({}) }));
vi.mock("../db.js", () => ({ prisma: {} }));

import { agentIndexRouter } from "./agent-index.js";

type Layer = { route?: { path: string; stack: Array<{ handle: (req: Request, res: Response) => Promise<void> }> } };
async function search(): Promise<{ status: number; body: unknown }> {
  const handler = (agentIndexRouter as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === "/search")!.route!.stack.at(-1)!.handle;
  const out = { status: 200, body: undefined as unknown };
  const res = { status(code: number) { out.status = code; return this; }, json(body: unknown) { out.body = body; return this; } };
  await handler({ body: { need: "reports" } } as Request, res as unknown as Response);
  return out;
}

describe("POST /agent-index/search", () => {
  beforeEach(() => vi.clearAllMocks());

  it("answers an internal failure with a general message", async () => {
    mocks.findAgents.mockRejectedValue(new Error("connect ECONNREFUSED memory.internal:8888"));
    expect(await search()).toEqual({ status: 500, body: { success: false, error: "Internal server error" } });
  });

  it("keeps a refusal's status and text", async () => {
    mocks.findAgents.mockRejectedValue(new HttpError(409, "The index is being rebuilt"));
    expect(await search()).toEqual({ status: 409, body: { success: false, error: "The index is being rebuilt" } });
  });
});
