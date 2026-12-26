/**
 * /tool-index/overview counts only the tools the admin's org can see: another org's custom
 * connector tools (a source hidden from this org) are not counted.
 */
import type { NextFunction, Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  tools: [
    { source: "mcp:github", enabled: true },
    { source: "mcp:github", enabled: false },
    { source: "mcp:org-b-private", enabled: true },
    { source: "mcp:org-b-private", enabled: true },
  ],
  hiddenFor: { "org-a": ["mcp:org-b-private"], "org-b": [] } as Record<string, string[]>,
}));

vi.mock("../db.js", () => ({
  prisma: {
    tool: {
      count: vi.fn(async ({ where }: { where?: { source?: { notIn: string[] }; enabled?: boolean } } = {}) =>
        m.tools.filter((t) => !where?.source?.notIn.includes(t.source) && (where?.enabled === undefined || t.enabled === where.enabled)).length),
    },
  },
}));
vi.mock("../lib/connector-visibility.js", () => ({ visibleToolsWhere: vi.fn(async (orgId: string) => ({ source: { notIn: m.hiddenFor[orgId] ?? [] } })) }));
vi.mock("../middleware/agent-acl.js", () => ({ isOrgAdmin: vi.fn(async () => true), isAgentAdmin: vi.fn(async () => true) }));
vi.mock("../services/tool-index/index.js", () => ({
  listTools: vi.fn(), searchTools: vi.fn(), toolIndexBankConfig: vi.fn(async () => ({})), toolIndexBankId: () => "bank",
}));
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));

const { toolIndexRouter } = await import("./tool-index.js");
const { runAs } = await import("../acl/principal.js");

type Handle = (req: Request, res: Response, next: NextFunction) => unknown;

function overview(orgId: string) {
  const layer = (toolIndexRouter as unknown as { stack: Array<{ route?: { path: string; stack: Array<{ handle: Handle }> } }> }).stack.find(
    (l) => l.route?.path === "/overview",
  )!;
  const handles = layer.route!.stack.map((l) => l.handle);
  const req = { method: "GET", url: "/overview", params: {}, query: {}, headers: {}, body: {} } as unknown as Request;
  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    let status = 200;
    const res = {
      status(code: number) { status = code; return res; },
      json(body: unknown) { resolve({ status, body }); return res; },
    } as unknown as Response;
    const step = (i: number) => (err?: unknown) => {
      if (err) return reject(err);
      Promise.resolve(handles[i]!(req, res, step(i + 1))).catch(reject);
    };
    runAs({ kind: "user", userId: `admin-${orgId}`, ids: [`admin-${orgId}`], orgId }, () => step(0)());
  });
}

describe("GET /tool-index/overview", () => {
  it("counts only the tools the admin's org can see", async () => {
    expect((await overview("org-a")).body).toMatchObject({ data: { tools: 2, enabled: 1 } });
    expect((await overview("org-b")).body).toMatchObject({ data: { tools: 4, enabled: 3 } });
  });
});
