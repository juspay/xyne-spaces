import { afterEach, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

const registry = vi.hoisted(() => vi.fn(async () => []));
vi.mock("../db.js", () => {
  const empty = { findMany: async () => [] };
  return { prisma: { mcpServer: empty, tool: empty, agent: empty, subagentDefinition: empty, serviceRegistry: { findMany: registry } } };
});
vi.mock("../logger.js", () => ({ createLogger: () => ({ info: vi.fn() }) }));
vi.mock("../acl/identity.js", () => ({}));
vi.mock("../acl/guard.js", () => ({ guard: () => (_req: Request, _res: Response, next: () => void) => next() }));
vi.mock("../acl/policies/org.js", () => ({ member: vi.fn() }));
vi.mock("../lib/spaces-agent-client.js", () => ({}));
vi.mock("../surfaces/spaces/client.js", () => ({}));
vi.mock("../lib/connector-visibility.js", () => ({}));
vi.mock("../mcp/connector-definitions.js", () => ({}));
vi.mock("xyne-claw-shared", () => ({ SUBAGENT_DEFINITIONS: [] }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  registry.mockClear();
});

it.each([
  ["one,two", "two", "two"],
  ["one,two", undefined, undefined],
  ["one", undefined, "one"],
  ["one", "two", "two"],
] as const)("lists gateway tools for tenants %s and workspace %s", async (tenants, workspace, expected) => {
  vi.stubEnv("ALLOWED_TENANTS", tenants);
  const { runAs } = await import("../acl/principal.js");
  const { toolsRouter } = await import("./tools.js");
  const headers = workspace ? { "x-spaces-workspace-id": workspace } : {};
  const req = { method: "GET", url: "/available", headers } as Request;
  await new Promise<void>((resolve, reject) => {
    const res = { json: () => resolve() } as Response;
    runAs({ kind: "user", userId: "u", ids: ["u"], orgId: "org" }, () => toolsRouter(req, res, reject));
  });
  expect(registry).toHaveBeenCalledTimes(expected ? 1 : 0);
  if (expected) expect(registry).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantUniqueId: expected } }));
});
