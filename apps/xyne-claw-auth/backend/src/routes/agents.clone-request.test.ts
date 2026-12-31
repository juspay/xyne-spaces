/**
 * Clone requests are resolved by the source agent's owner, whichever of their ids the agent row
 * carries (canonical or Spaces alias), or an agent admin; anyone else is refused.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  // Anything: callable, and every property and call result is another one (the route table
  // agents.ts builds at import needs handlers; resolveCloneRequest uses none of these).
  const anything: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === "then" || typeof k === "symbol" ? undefined : anything),
    apply: () => anything,
  });
  // A module whose every export is `anything`, except the ones given.
  const stub = (extra: Record<string, unknown> = {}) =>
    new Proxy(extra, {
      has: (t, k) => k !== "then" && (k in t || typeof k === "string"),
      get: (t, k) => (k in t ? t[k as string] : k === "then" ? undefined : anything),
    });
  return {
    stub,
    request: { id: "req-1", requestType: "clone", agentId: "ag-1", status: "pending" } as Record<string, unknown>,
    agent: { id: "ag-1", orgId: "org-1", ownerUserId: "spaces-alias-a" },
    claim: vi.fn(async () => ({ count: 1 })),
    admins: new Set<string>(),
    order: [] as string[],
    store: vi.fn(async () => ({ marker: "⟦text:t_000000000000000000000001⟧" })),
    audit: vi.fn(async () => undefined),
    skillUpdate: vi.fn(async () => ({})),
    resolve: vi.fn(async () => ({})),
  };
});

vi.mock("../repositories/index.js", () => m.stub({
  agentRequestRepository: { findById: vi.fn(async () => m.request), claimPendingClone: m.claim, updateStatus: m.resolve },
  skillRepository: {
    findById: vi.fn(async () => ({ id: "sk-1", slug: "runbook", name: "Runbook", orgId: "org-1", updatedAt: new Date(1000) })),
    listFiles: vi.fn(async () => [{ id: "f1" }]),
    update: m.skillUpdate,
  },
  agentRepository: { findById: vi.fn(async () => m.agent) },
}));
vi.mock("../middleware/agent-acl.js", () => m.stub({
  getRequesterId: (req: { headers: Record<string, string> }) => req.headers["x-user-id"],
  getOrgId: () => "org-1",
  isAgentAdmin: vi.fn(async (userId: string) => m.admins.has(userId)),
}));
for (const path of [
  "../acl/guard.js", "../acl/policies/agent-run.js", "../acl/policies/agent.js", "../acl/policies/org.js", "../acl/policies/spaces-target.js",
  "../agent-proactivity/card.js", "../agent-proactivity/config.js", "../awakening/lifecycle.js", "../config.js", "../crypto.js",
  "../lib/admin-org-scope.js", "../lib/agent-config-validation.js", "../lib/agent-draft-card.js", "../lib/agent-grants.js",
  "../lib/agent-run-health.js", "../lib/claude-creds.js", "../lib/claude-models-credential.js", "../lib/codex-creds.js",
  "../lib/http.js", "../lib/llm-endpoints.js", "../lib/local-harness.js", "../lib/mcp-connection-relay.js",
  "../lib/mcp-credential-vault.js", "../lib/model-credential-flows.js", "../lib/model-settings-audit.js",
  "../lib/new-agent-tool-defaults.js", "../lib/org-scoped-slugs.js", "../lib/provider-credential-scope.js", "../lib/provider-credential-verify.js",
  "../lib/safe-fetch.js", "../lib/service-assertion.js", "../lib/spaces-agent-client.js", "../lib/spaces-api.js", "../lib/spaces-bot.js",
  "../lib/spaces-db.js", "../lib/spaces-kb.js", "../lib/subagent-resolver.js", "../lib/users-jit.js", "../logger.js",
  "../middleware/pin-user-id-param.js", "../redis.js", "../services/agent-index/index.js",
  "../tool-sync.js", "../validation.js", "./texts.js", "./tools.js",
]) {
  vi.doMock(path, () => m.stub());
}
vi.doMock("../lib/data-plane.js", () => m.stub({ storeText: m.store }));
vi.doMock("../lib/audit.js", () => m.stub({ writeAuditLog: m.audit }));

const updateMany = vi.fn(async () => ({ count: 1 }));
const upsert = vi.fn(async ({ create }: { create: Record<string, unknown> }) => create);
vi.doMock("../db.js", () => ({
  prisma: {
    agent: { findUnique: async () => ({ id: "callee", ownerUserId: "user-a" }) },
    agentDelegationGrant: { findUnique: async () => null, upsert, updateMany },
  },
}));

const { agentsRouter, resolveCloneRequest } = await import("./agents.js");
const { runAs } = await import("../acl/principal.js");

const person = (userId: string, ids: string[], orgId = "org-1") => ({ kind: "user" as const, userId, ids, orgId });

beforeEach(() => {
  vi.clearAllMocks();
  m.admins.clear();
  m.request = { id: "req-1", orgId: "org-1", requestType: "clone", agentId: "ag-1", status: "pending" };
});

describe("resolveCloneRequest", () => {
  it("lets the owner resolve it when the agent row carries their Spaces alias", async () => {
    const result = await runAs(person("user-a", ["user-a", "spaces-alias-a"]), () => resolveCloneRequest("req-1", "user-a", "reject"));
    expect(result).toEqual({ ok: true, status: "rejected" });
    expect(m.claim).toHaveBeenCalled();
  });

  it("refuses another member of the org, and another org's person, without touching the request", async () => {
    for (const p of [person("user-b", ["user-b"]), person("user-c", ["user-c"], "org-2")]) {
      const result = await runAs(p, () => resolveCloneRequest("req-1", p.userId, "reject"));
      expect(result, p.userId).toMatchObject({ ok: false, code: 403 });
    }
    expect(m.claim).not.toHaveBeenCalled();
  });

  it("puts a reviewer's sealed note at the data plane before the claim, stores only its marker, and keeps it out of the audit line", async () => {
    m.store.mockImplementationOnce(async () => (m.order.push("note"), { marker: "⟦text:t_000000000000000000000001⟧" }));
    m.claim.mockImplementationOnce(async () => (m.order.push("claim"), { count: 1 }));
    const note = { source: { box: { keyId: "k", epk: "e", sealed: "s" }, deviceSignature: "sig" }, base: undefined } as never;
    const result = await runAs(person("user-a", ["user-a", "spaces-alias-a"]), () => resolveCloneRequest("req-1", "user-a", "reject", note));
    expect(result).toEqual({ ok: true, status: "rejected" });
    expect(m.order).toEqual(["note", "claim"]);
    expect(m.store).toHaveBeenCalledWith({ orgId: "org-1", userId: "user-a" }, "request-note", { orgId: "org-1", requestId: "req-1" }, expect.objectContaining({ deviceSignature: "sig" }), { base: undefined });
    expect(m.claim).toHaveBeenCalledWith("req-1", "rejected", "user-a", "⟦text:t_000000000000000000000001⟧");
    expect(JSON.stringify(m.audit.mock.calls)).not.toContain("⟦");
  });

  it("stores no note for a reject without one", async () => {
    await runAs(person("user-a", ["user-a", "spaces-alias-a"]), () => resolveCloneRequest("req-1", "user-a", "reject"));
    expect(m.store).not.toHaveBeenCalled();
    expect(m.claim).toHaveBeenCalledWith("req-1", "rejected", "user-a", null);
  });
});

describe("delegation grant approval", () => {
  it.each([
    ["user-a", ["user-a", "spaces-alias-a"], "spaces-alias-a", "approved"],
    ["user-b", ["user-b"], "user-a", "pending"],
    ["user-a", ["user-a"], "user-b", "pending"],
  ] as const)("checks both agent owners for requester %s with ids %j", async (userId, ids, ownerUserId, status) => {
    const route = agentsRouter.stack.find((layer) => layer.route?.path === "/:slug/delegation-grants" && layer.route.stack.some((handler) => handler.method === "post"));
    const post = route!.route!.stack.at(-1)!.handle;
    const req = { agentContext: { agent: { ...m.agent, ownerUserId } }, headers: { "x-user-id": userId }, body: { calleeSlug: "callee", requestReason: "Share work" } };
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    await runAs(person(userId, [...ids]), () => post(req as never, res as never, vi.fn()));
    expect(res.status).toHaveBeenCalledWith(201);
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ status }) }));
  });
});

describe("delegation request decision", () => {
  it.each([
    ["the owner, under any of their ids", ["user-a", "spaces-alias-a"], "spaces-alias-a", true, 200],
    ["an admin who isn't the owner, approving", ["admin"], "user-a", true, 403],
    ["an admin who isn't the owner, declining", ["admin"], "user-a", false, 200],
    ["an admin, for an agent with no owner", ["admin"], null, true, 200],
  ] as const)("%s", async (_who, ids, ownerUserId, approve, status) => {
    updateMany.mockClear();
    const route = agentsRouter.stack.find((layer) => layer.route?.path === "/:slug/delegation-requests/:grantId/decision");
    const decide = route!.route!.stack.at(-1)!.handle;
    const req = { agentContext: { agent: { ...m.agent, ownerUserId } }, headers: { "x-user-id": ids[0] }, params: { grantId: "g1" }, body: { approve } };
    const res = { statusCode: 200, status(code: number) { this.statusCode = code; return this; }, json: vi.fn() };
    await runAs(person(ids[0], [...ids]), () => decide(req as never, res as never, vi.fn()));
    expect(res.statusCode).toBe(status);
    expect(updateMany).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
  });
});

describe("approving a skill request", () => {
  const seen = { updatedAt: new Date(1000).toISOString(), fileIds: ["f1"] };
  it.each([
    ["the version the admin looked at", "push_to_global", { reviewed: seen }, 200],
    ["a page that names no version", "push_to_global", {}, 200],
    ["a skill saved since", "push_to_global", { reviewed: { ...seen, updatedAt: new Date(999).toISOString() } }, 409],
    ["files replaced since", "push_to_global", { reviewed: { ...seen, fileIds: ["f0"] } }, 409],
    ["a version of another shape", "push_to_global", { reviewed: "latest" }, 400],
    ["a proposed text, which has its own route", "skill_update", {}, 400],
  ] as const)("%s", async (_what, requestType, body, status) => {
    m.request = { id: "req-1", orgId: "org-1", targetType: "skill", skillId: "sk-1", requestType, status: "pending" };
    const route = agentsRouter.stack.find((layer) => layer.route?.path === "/requests/:requestId/approve");
    const approve = route!.route!.stack.at(-1)!.handle;
    const req = { headers: { "x-user-id": "admin", "x-org-id": "org-1" }, params: { requestId: "req-1" }, body };
    const res = { statusCode: 200, status(code: number) { this.statusCode = code; return this; }, json: vi.fn() };
    await approve(req as never, res as never, vi.fn());
    expect(res.statusCode).toBe(status);
    expect(m.skillUpdate).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
    expect(m.resolve).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
  });
});
