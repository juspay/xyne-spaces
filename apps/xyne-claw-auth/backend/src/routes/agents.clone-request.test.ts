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
    updateGrant: vi.fn(async () => ({ count: 1 })),
    upsertGrant: vi.fn(async (args: { create: { status: string } }) => ({ ...args.create, id: "g1" })),
    callee: {} as Record<string, unknown>,
    aliases: [] as string[],
    requester: "",
  };
});

vi.mock("../repositories/index.js", () => m.stub({
  agentRequestRepository: { findById: vi.fn(async () => m.request), claimPendingClone: m.claim },
  agentRepository: { findById: vi.fn(async () => m.agent) },
}));
vi.mock("../middleware/agent-acl.js", () => m.stub({ isAgentAdmin: vi.fn(async (userId: string) => m.admins.has(userId)), getRequesterId: () => m.requester }));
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
  "../redis.js", "../services/agent-index/index.js",
  "../tool-sync.js", "../validation.js", "./texts.js", "./tools.js",
]) {
  vi.doMock(path, () => m.stub());
}
vi.doMock("../lib/data-plane.js", () => m.stub({ storeText: m.store }));
vi.doMock("../db.js", () => ({ prisma: {
  agent: { findUnique: async () => m.callee },
  agentDelegationGrant: { updateMany: m.updateGrant, upsert: m.upsertGrant, findUnique: async () => null },
} }));
vi.doMock("../middleware/pin-user-id-param.js", () => m.stub({ getRequesterAliases: () => m.aliases }));
vi.doMock("../lib/audit.js", () => m.stub({ writeAuditLog: m.audit }));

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

describe("POST /:slug/delegation-requests/:grantId/decision", () => {
  type Layer = { route?: { path: string; stack: Array<{ handle: (req: unknown, res: unknown) => Promise<void> }> } };
  const decide = async (userId: string, ids: string[], ownerUserId: string | null, approve: boolean) => {
    m.updateGrant.mockClear();
    m.aliases = ids;
    m.requester = userId;
    const layer = (agentsRouter as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === "/:slug/delegation-requests/:grantId/decision")!;
    const res = { code: 200, status(c: number) { this.code = c; return this; }, json() { return this; } };
    // The guards in front let the owner and agent admins through (middleware/agent-acl.ts).
    await layer.route!.stack.at(-1)!.handle({ params: { grantId: "g1" }, body: { approve }, agentContext: { agent: { id: "ag-1", ownerUserId } } }, res);
    return { code: res.code, written: m.updateGrant.mock.calls.length };
  };

  it("is approved by the agent's owner, under any of their ids", async () => {
    expect(await decide("user-a", ["user-a", "spaces-alias-a"], "spaces-alias-a", true)).toEqual({ code: 200, written: 1 });
  });

  it("lets an admin who isn't the owner decline, and approve only for an agent with no owner", async () => {
    expect(await decide("admin", ["admin"], "user-a", true)).toEqual({ code: 403, written: 0 });
    expect(await decide("admin", ["admin"], "user-a", false)).toEqual({ code: 200, written: 1 });
    expect(await decide("admin", ["admin"], null, true)).toEqual({ code: 200, written: 1 });
  });
});

describe("POST /:slug/delegation-grants", () => {
  it("approves at once only when the owner of both agents asks", async () => {
    type Layer = { route?: { path: string; methods: { post?: boolean }; stack: Array<{ handle: (req: unknown, res: unknown) => Promise<void> }> } };
    const layer = (agentsRouter as unknown as { stack: Layer[] }).stack.find((l) => l.route?.path === "/:slug/delegation-grants" && l.route.methods.post)!;
    m.callee = { id: "ag-2", slug: "other", name: "Other", ownerUserId: "user-a", enabled: true };
    for (const [who, status] of [["user-a", "approved"], ["admin", "pending"]] as const) {
      m.aliases = [who];
      m.requester = who;
      const res = { status() { return this; }, json() { return this; } };
      const agent = { id: "ag-1", slug: "helper", name: "Helper", orgId: "org-1", ownerUserId: "user-a" };
      await layer.route!.stack.at(-1)!.handle({ params: { slug: "helper" }, body: { calleeSlug: "other" }, agentContext: { agent } }, res);
      expect(m.upsertGrant.mock.lastCall![0].create.status, who).toBe(status);
    }
  });
});
