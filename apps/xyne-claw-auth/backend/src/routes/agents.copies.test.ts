/**
 * Every way to copy an agent, from the entry point to its row: the copy's config holds markers of
 * its own texts only. A clone takes no config; a provisioned agent gets copies of its texts.
 */
import type { Request, Response } from "express";
import { collectTextMarkers } from "xyne-claw-shared/text-refs";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown> & { id: string };
type Slot = { orgId: string; agentId: string; key?: string };

const m = vi.hoisted(() => {
  const anything: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === "then" || typeof k === "symbol" ? undefined : anything),
    apply: () => anything,
  });
  const stub = (extra: Record<string, unknown> = {}) =>
    new Proxy(extra, {
      has: (t, k) => k !== "then" && (k in t || typeof k === "string"),
      get: (t, k) => (k in t ? t[k as string] : k === "then" ? undefined : anything),
    });
  return { stub, agents: new Map<string, Row>(), request: {} as Row, texts: new Map<string, { kind: string; to: Slot; reason: string }>() };
});

vi.mock("../db.js", () => {
  const add = (data: Record<string, unknown>) => {
    const row = { orgId: (data["org"] as { connect: Row } | undefined)?.connect.id, skills: [], tools: [], ...data, id: `agent-${m.agents.size + 1}` } as Row;
    m.agents.set(row.id, row);
    return row;
  };
  const find = (where: Record<string, unknown>) => {
    const { orgId, slug, id } = { ...where, ...(where["orgId_slug"] as object | undefined) } as Record<string, unknown>;
    return [...m.agents.values()].find((a) => (id ? a.id === id : a["orgId"] === orgId && a["slug"] === slug)) ?? null;
  };
  const prisma: Record<string, unknown> = {
    agent: {
      findMany: async () => [],
      findUnique: async ({ where }: { where: Record<string, unknown> }) => find(where),
      findFirst: async ({ where }: { where: { AND?: Record<string, unknown>[] } & Record<string, unknown> }) => find(where.AND?.[0] ?? where),
      create: async ({ data }: { data: Record<string, unknown> }) => add(data),
      upsert: async ({ where, create }: { where: Record<string, unknown>; create: Record<string, unknown> }) => find(where) ?? add(create),
      update: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => Object.assign(find(where)!, data),
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => (Object.assign(find({ id: where["id"] })!, data), { count: 1 }),
    },
    agentPromptVersion: { create: async ({ data }: { data: object }) => ({ id: "version-1", ...data }) },
    agentRequest: { findUnique: async () => m.request, updateMany: async () => ({ count: 1 }), update: async () => m.request },
    user: { findUnique: async () => ({ orgId: "org-1" }) },
    $transaction: async (run: (tx: unknown) => unknown) => run(prisma),
  };
  return { prisma };
});
vi.mock("../lib/data-plane.js", async (original) => ({
  ...(await original<typeof import("../lib/data-plane.js")>()),
  copyStoredText: vi.fn(async (kind: string, _from: Slot, to: Slot, reason: string) => {
    const marker = `⟦text:t_${String(m.texts.size + 1).padStart(24, "0")}⟧`;
    m.texts.set(marker, { kind, to, reason });
    return { marker, versionMarker: marker, version: 1 };
  }),
}));
vi.mock("../middleware/agent-acl.js", () => m.stub({ getRequesterId: () => "user-1", getOrgId: () => "org-1", isAgentAdmin: async () => false }));
vi.mock("../acl/guard.js", () => ({ guard: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock("../lib/users-jit.js", () => m.stub({ getDefaultOrgId: async () => "org-1" }));
for (const path of [
  "../acl/policies/agent-run.js", "../acl/policies/agent.js", "../acl/policies/org.js", "../acl/policies/spaces-target.js", "../agent-proactivity/card.js",
  "../awakening/lifecycle.js", "../crypto.js", "../lib/admin-org-scope.js", "../lib/agent-draft-card.js", "../lib/agent-grants.js",
  "../lib/agent-run-health.js", "../lib/claude-creds.js", "../lib/claude-models-credential.js", "../lib/codex-creds.js",
  "../lib/connector-availability.js", "../lib/llm-endpoints.js", "../lib/local-harness.js", "../lib/mcp-connection-relay.js", "../lib/mcp-credential-vault.js",
  "../lib/model-credential-flows.js", "../lib/model-settings-audit.js", "../lib/new-agent-tool-defaults.js", "../lib/provider-credential-scope.js",
  "../lib/provider-credential-verify.js", "../lib/safe-fetch.js", "../lib/spaces-agent-client.js", "../lib/spaces-api.js", "../lib/spaces-bot.js",
  "../lib/spaces-db.js", "../lib/spaces-kb.js", "../lib/subagent-resolver.js", "../redis.js", "../services/agent-index/index.js", "../tool-sync.js", "./tools.js",
]) {
  vi.doMock(path, () => m.stub());
}
vi.doMock("../lib/audit.js", () => m.stub({ writeAuditLog: async () => undefined }));

const { default: exported, resolveCloneRequest, ...rest } = await import("./agents.js") as unknown as Record<string, unknown> & typeof import("./agents.js");
const router = ((rest as Record<string, unknown>)["agentsRouter"] ?? exported) as { handle: (req: Request, res: Response, next: (err?: unknown) => void) => void };
const { applyAgentToolAction } = await import("../lib/agent-tools-apply.js");
const { provisionDefaultAgents } = await import("../lib/provision-org-agents.js");
const { runAs } = await import("../acl/principal.js");

const marker = (c: string) => `⟦text:t_${c.repeat(24)}⟧`;
const config = {
  planModePrompt: marker("a"),
  skillTriggers: [{ id: "one", toolName: "kb-search", skillSlug: "Cite", when: "after", prompt: marker("b") }],
  outputFormat: { type: "markdown", template: marker("c") },
};
const post = (url: string) =>
  new Promise<number>((resolve, reject) => {
    let status = 200;
    const req = { method: "POST", url, originalUrl: url, headers: {}, query: {}, body: { name: "Mine" } } as unknown as Request;
    const res = { status: (code: number) => ((status = code), res), json: () => (resolve(status), res) } as unknown as Response;
    router.handle(req, res, reject);
  });
const person = { kind: "user" as const, userId: "user-1", ids: ["user-1"], orgId: "org-1" };

beforeEach(() => {
  m.agents.clear();
  m.texts.clear();
  m.agents.set("agent-1", { id: "agent-1", orgId: "org-1", slug: "ask-ai", name: "Helper", description: "", scope: "global", ownerUserId: "user-1", systemPrompt: marker("d"), config, skills: [], tools: [] });
  m.request = { id: "req-1", orgId: "org-1", requestType: "clone", agentId: "agent-1", requesterId: "user-2", status: "pending" };
});

describe("a copied agent's config", () => {
  it.each<[string, () => Promise<unknown>]>([
    ["the clone route", async () => expect(await post("/ask-ai/clone")).toBe(201)],
    ["an approved clone request", async () => expect(await runAs(person, () => resolveCloneRequest("req-1", "user-1", "approve"))).toMatchObject({ ok: true, status: "approved" })],
    ["the clone-agent tool", async () => expect(await applyAgentToolAction("clone-agent", { sourceSlug: "ask-ai", name: "Mine" }, "user-1")).toMatchObject({ ok: true })],
  ])("holds no text after %s", async (_name, run) => {
    await run();
    expect(m.agents.size).toBe(2);
    const clone = m.agents.get("agent-2")!;
    expect(clone["config"]).toEqual({ revision: expect.any(String) });
    expect([...m.texts]).toEqual([[clone["systemPrompt"], { kind: "agent-prompt", to: { orgId: "org-1", agentId: "agent-2" }, reason: "clone" }]]);
  });

  it("holds copies of its own after provisioning into another org", async () => {
    await provisionDefaultAgents("org-2");
    const copy = [...m.agents.values()].find((a) => a["orgId"] === "org-2" && a["slug"] === "ask-ai")!;
    const markers = collectTextMarkers(copy["config"]);
    expect(markers).toHaveLength(3);
    for (const own of markers) expect(m.texts.get(`⟦text:${own}⟧`)).toMatchObject({ kind: "agent-setting", to: { orgId: "org-2", agentId: copy.id }, reason: "provision" });
    expect(m.agents.get("agent-1")!["config"]).toEqual(config);
  });
});
