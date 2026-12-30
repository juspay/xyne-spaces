/** PUT /agents/:slug: a contributor edits how the agent works; its handle, whether it is on and who may use it are its owner's or an admin's. */
import type { Request, Response, Router } from "express";
import { beforeEach, expect, it, vi } from "vitest";

const privacy = { mode: "whitelist", whitelist: ["user-b", "user-c"] };
const agent = vi.hoisted(() => ({
  id: "ag-1", slug: "helper", orgId: "org-1", name: "Helper", description: "", scope: "global", ownerUserId: "owner", enabled: true, systemPrompt: "prompt", skills: [], kbScope: "COLLECTIONS",
  config: { tools: { direct: ["search"] }, privacy: { mode: "whitelist", whitelist: ["user-b", "user-c"] } },
}));
const update = vi.hoisted(() => vi.fn());
vi.mock("../redis.js", () => ({ redisService: { getConnection: () => ({}) } }));
vi.mock("../db.js", () => ({ prisma: { orgMember: { findUnique: async () => null }, user: { findUnique: async () => null } } }));
vi.mock("../lib/audit.js", () => ({ writeAuditLog: async () => {} }));
vi.mock("../acl/policies/agent.js", async (original) => ({ ...(await original<object>()), edit: async () => true }));
vi.mock("../acl/guard.js", async (original) => ({ ...(await original<object>()), guard: () => (_q: unknown, _s: unknown, next: () => void) => next() }));
vi.mock("../middleware/agent-acl.js", async (original) => ({ ...(await original<object>()), isAgentAdmin: async (userId: string) => userId === "admin" }));
vi.mock("../repositories/index.js", async (original) => ({
  ...(await original<object>()),
  agentRepository: { findBySlug: async (slug: string) => (slug === "helper" ? agent : null), update },
  agentShareRepository: { findByAgentAndUser: async (_a: string, userId: string) => (userId === "contributor" ? { role: "CONTRIBUTOR" } : null) },
}));

const { runAs } = await import("../acl/principal.js");
const { agentsRouter } = await import("./agents.js");

const put = (userId: string, body: Record<string, unknown>) => runAs({ kind: "user", userId, ids: [userId], orgId: "org-1" }, () => new Promise<{ status: number; error?: string }>((resolve, reject) => {
  const req = { method: "PUT", url: "/helper", originalUrl: "/helper", query: {}, body, headers: { "x-user-id": userId, "x-org-id": "org-1" } };
  let status = 200;
  const res = { status: (code: number) => ((status = code), res), setHeader: () => res, json: (b: { error?: string }) => (resolve({ status, ...(b.error ? { error: b.error } : {}) }), res) };
  (agentsRouter as Router)(req as unknown as Request, res as unknown as Response, reject);
}));

beforeEach(() => {
  update.mockReset().mockImplementation(async (_slug: string, _org: string, data: object) => ({ ...agent, ...data }));
});

const ownersOnly: Array<[string, Record<string, unknown>]> = [
  ["the handle", { slug: "other" }],
  ["on or off", { enabled: false }],
  ["who may use it: everyone", { config: { tools: {} } }],
  ["who may use it: one person less", { config: { privacy: { mode: "whitelist", whitelist: ["user-b"] } } }],
];

it.each(ownersOnly)("%s: refused for a contributor, saved for the owner and an admin", async (_name, body) => {
  expect(await put("contributor", structuredClone(body))).toMatchObject({ status: 409, error: expect.stringContaining("Only the agent's owner or an admin can") });
  expect(update).not.toHaveBeenCalled();
  for (const who of ["owner", "admin"]) expect(await put(who, structuredClone(body))).toEqual({ status: 200 });
  expect(update).toHaveBeenCalledTimes(2);
});

it("a contributor saves the rest, also when the page sends the owner's settings back unchanged", async () => {
  const config = { tools: { direct: ["search", "fetch"] }, privacy: { ...privacy, whitelist: ["user-c", "user-b"] } };
  expect(await put("contributor", { name: "Better helper", slug: "helper", enabled: true, config })).toEqual({ status: 200 });
  expect(update).toHaveBeenCalledWith("helper", "org-1", expect.objectContaining({ name: "Better helper", config: expect.objectContaining({ tools: config.tools }) }));
});
