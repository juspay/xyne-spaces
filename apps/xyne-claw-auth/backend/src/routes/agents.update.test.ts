/**
 * Saving an agent's settings and approving a request, at their handlers: what each writes. Who may
 * call them is the guard's (acl tests).
 */
import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
type Handler = (req: Request, res: Response) => Promise<unknown>;

const m = vi.hoisted(() => {
  // Anything: callable, and every property and call result is another one (agents.ts builds its
  // route table at import).
  const anything: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === "then" || typeof k === "symbol" ? undefined : anything),
    apply: () => anything,
  });
  const stub = (extra: Record<string, unknown> = {}) =>
    new Proxy(extra, {
      has: (t, k) => k !== "then" && (k in t || typeof k === "string"),
      get: (t, k) => (k in t ? t[k as string] : k === "then" ? undefined : anything),
    });
  return {
    stub,
    agent: {} as Record<string, unknown>,
    /** The agent row once another tab has saved. */
    later: null as Record<string, unknown> | null,
    request: {} as Record<string, unknown>,
    skill: { id: "sk-1", slug: "triage", name: "Triage", orgId: "org-1", updatedAt: new Date(1000) },
    write: vi.fn(async () => ({ count: 1 })),
    skillUpdate: vi.fn(async () => undefined),
    resolved: vi.fn(async () => undefined),
  };
});

vi.mock("../repositories/index.js", () => m.stub({
  agentRepository: { findBySlug: vi.fn(async () => m.agent), findById: vi.fn(async () => m.later ?? m.agent), update: vi.fn(async () => m.agent) },
  agentShareRepository: { findByAgentAndUser: vi.fn(async () => null) },
  agentRequestRepository: { findById: vi.fn(async () => m.request), updateStatus: m.resolved },
  skillRepository: { findById: vi.fn(async () => m.skill), listFiles: vi.fn(async () => [{ id: "f1" }]), update: m.skillUpdate },
}));
vi.mock("../middleware/agent-acl.js", () => m.stub({ getRequesterId: () => "user-a", getOrgId: () => "org-1", isAgentAdmin: vi.fn(async () => true) }));
vi.mock("../db.js", () => ({ prisma: { agent: { updateMany: m.write } } }));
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
vi.doMock("../lib/data-plane.js", () => m.stub());
vi.doMock("../lib/audit.js", () => m.stub({ writeAuditLog: vi.fn(async () => undefined) }));

const { agentsRouter } = await import("./agents.js");

/** Run the handler of one route, behind its guard. */
async function call(method: "put" | "post", path: string, params: Row, body?: Row): Promise<number> {
  const layers = agentsRouter.stack as unknown as Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Handler }> } }>;
  const route = layers.find((l) => l.route?.path === path && l.route.methods[method])!.route!;
  let status = 200;
  const res = { status: (s: number) => ((status = s), res), json: () => res };
  await route.stack.at(-1)!.handle({ params, body, headers: {} } as unknown as Request, res as unknown as Response);
  return status;
}

const list = (...ids: string[]) => ({ mode: "whitelist", whitelist: ids });

beforeEach(() => {
  vi.clearAllMocks();
  m.agent = { id: "ag-1", slug: "helper", name: "Helper", orgId: "org-1", scope: "personal", ownerUserId: "user-a", updatedAt: new Date(1), config: { model: "a", privacy: list("u1") } };
  m.later = null;
  m.request = { id: "req-1", status: "pending", targetType: "skill", skillId: "sk-1", agentId: null, requestType: "push_to_global" };
});

describe("saving an agent's settings", () => {
  const save = (body: Row) => call("put", "/:slug", { slug: "helper" }, body);

  it("keeps who may use the agent when the save leaves it out or is about the rest", async () => {
    expect(await save({ config: { model: "b" } })).toBe(200);
    expect(await save({ config: { model: "b", privacy: list("old") }, configPart: "rest" })).toBe(200);
    for (const [sent] of m.write.mock.calls as unknown as Array<[{ data: Row }]>) expect(sent.data).toEqual({ config: { model: "b", privacy: list("u1") } });
    expect(m.write).toHaveBeenCalledTimes(2);
  });

  it("writes each half over what another tab saved meanwhile", async () => {
    m.later = { ...m.agent, updatedAt: new Date(2), config: { model: "c", privacy: list("u2") } };
    await save({ config: { model: "b", privacy: list("u1") }, configPart: "rest" });
    expect(m.write).toHaveBeenLastCalledWith({ where: { id: "ag-1", updatedAt: new Date(2) }, data: { config: { model: "b", privacy: list("u2") } } });
    await save({ config: { model: "a", privacy: list("u3") }, configPart: "privacy" });
    expect(m.write).toHaveBeenLastCalledWith({ where: { id: "ag-1", updatedAt: new Date(2) }, data: { config: { model: "c", privacy: list("u3") } } });
  });

  it("answers 409 when the row changed between the read and the write", async () => {
    m.write.mockResolvedValueOnce({ count: 0 });
    expect(await save({ config: { model: "b" } })).toBe(409);
  });
});

describe("approving a skill's request", () => {
  const approve = (body?: Row) => call("post", "/requests/:requestId/approve", { requestId: "req-1" }, body);
  const reviewed = { updatedAt: new Date(1000).toISOString(), fileIds: ["f1"] };

  it("makes the reviewed version global, and one from a page that doesn't say which it showed", async () => {
    expect(await approve({ reviewed })).toBe(200);
    expect(await approve()).toBe(200);
    expect(m.skillUpdate).toHaveBeenCalledTimes(2);
    expect(m.resolved).toHaveBeenCalledTimes(2);
  });

  it("refuses another version (409), a malformed one (400) and a proposed text (400)", async () => {
    expect(await approve({ reviewed: { ...reviewed, fileIds: ["f1", "f2"] } })).toBe(409);
    expect(await approve({ reviewed: { updatedAt: 1 } })).toBe(400);
    m.request = { ...m.request, requestType: "skill_update" };
    expect(await approve({ reviewed })).toBe(400);
    expect(m.skillUpdate).not.toHaveBeenCalled();
    expect(m.resolved).not.toHaveBeenCalled();
  });
});
