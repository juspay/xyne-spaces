/** Reading an agent: its editors get every setting; others see that a list of who may run it is set, with only themselves on it. */
import type { Request, Response, Router } from "express";
import { expect, it, vi } from "vitest";

const agent = vi.hoisted(() => ({
  id: "ag-1", slug: "helper", orgId: "org-1", name: "Helper", scope: "global", ownerUserId: "user-a", systemPrompt: "prompt", skills: [],
  config: { tools: { direct: ["search"] }, privacy: { mode: "whitelist", whitelist: ["user-b", "user-c", "user-d"] } },
}));
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({}) } }));
vi.mock("../db.js", () => ({ prisma: { orgMember: { findUnique: async () => null }, user: { findUnique: async () => null } } }));
vi.mock("../acl/guard.js", async (original) => ({ ...(await original<object>()), guard: () => (_q: unknown, _s: unknown, next: () => void) => next() }));
vi.mock("../acl/policies/agent.js", async (original) => ({ ...(await original<object>()), edit: async (p: { userId: string }) => p.userId === "editor" }));
vi.mock("../repositories/index.js", async (original) => ({
  ...(await original<object>()),
  agentRepository: { findBySlugWithRelations: async () => agent, listVisible: async () => [agent] },
}));

const { runAs } = await import("../acl/principal.js");
const { agentsRouter } = await import("./agents.js");

type Config = Record<string, unknown>;
const configFor = (userId: string, url: string) => runAs({ kind: "user", userId, ids: [userId], orgId: "org-1" }, () => new Promise<Config>((resolve, reject) => {
  const req = { method: "GET", url, originalUrl: url, query: Object.fromEntries(new URL(url, "http://x").searchParams), headers: { "x-user-id": userId, "x-org-id": "org-1" } };
  const res = { status: () => res, setHeader: () => res, json: (b: { data: { config: Config } | Array<{ config: Config }> }) => (resolve([b.data].flat()[0]!.config), res) };
  (agentsRouter as Router)(req as unknown as Request, res as unknown as Response, reject);
}));

it.each(["/helper", "/?view=full"])("GET %s", async (url) => {
  for (const userId of ["user-a", "editor"]) expect(await configFor(userId, url)).toEqual(agent.config);
  expect(await configFor("user-b", url)).toEqual({ ...agent.config, privacy: { mode: "whitelist", whitelist: ["user-b"] } });
  expect((await configFor("user-x", url))["privacy"]).toEqual({ mode: "whitelist", whitelist: [] });
});
