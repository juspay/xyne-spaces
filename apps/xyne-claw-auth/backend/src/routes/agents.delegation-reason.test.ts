/** Why one agent asks to call another: a stored text on the grant, which the bot's message only points to. */
import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
  return {
    stub,
    calleeOwner: "user-2",
    grant: null as Record<string, unknown> | null,
    upsert: vi.fn(),
    posted: vi.fn(async (..._args: unknown[]) => undefined),
    storeText: vi.fn(),
    deleteTexts: vi.fn(async (..._args: unknown[]) => undefined),
  };
});

const caller = { id: "agent-1", orgId: "org-1", slug: "helper", name: "Helper", ownerUserId: "user-1" };
const next = (_req: unknown, _res: unknown, go: () => void) => go();

vi.mock("../repositories/index.js", () => m.stub({ userRepository: { findById: vi.fn(async () => ({ name: "Asha" })) } }));
vi.mock("../db.js", () => ({
  prisma: {
    agent: { findUnique: vi.fn(async () => ({ id: "agent-2", slug: "ledger", name: "Ledger", ownerUserId: m.calleeOwner, owner: null })) },
    agentDelegationGrant: {
      findUnique: vi.fn(async () => m.grant),
      findFirst: vi.fn(async () => m.grant),
      deleteMany: vi.fn(async () => ({ count: m.grant ? 1 : 0 })),
      upsert: vi.fn(async (args: { create: Record<string, unknown>; update: Record<string, unknown> }) => {
        m.upsert(args);
        return { id: "grant-1", ...(m.grant ? { ...m.grant, ...args.update } : args.create) };
      }),
    },
  },
}));
vi.mock("../middleware/agent-acl.js", () => m.stub({
  getRequesterId: () => "user-1",
  getOrgId: () => "org-1",
  requireAgentOwnerOrAdmin: (req: { agentContext?: unknown }, _res: unknown, go: () => void) => ((req.agentContext = { agent: caller }), go()),
}));
vi.mock("../acl/guard.js", () => ({ guard: () => next }));
vi.mock("../lib/service-assertion.js", () => m.stub({ callerService: () => undefined }));
vi.mock("../lib/data-plane.js", async (original) => ({ ...(await original<typeof import("../lib/data-plane.js")>()), storeText: m.storeText, deleteTexts: m.deleteTexts, deleteNamedTexts: m.deleteTexts }));
for (const path of [
  "../acl/policies/agent-run.js", "../acl/policies/agent.js", "../acl/policies/org.js", "../acl/policies/spaces-target.js", "../awakening/lifecycle.js",
  "../agent-proactivity/card.js", "../crypto.js", "../lib/admin-org-scope.js", "../lib/agent-draft-card.js", "../lib/agent-grants.js", "../lib/agent-run-health.js", "../lib/audit.js",
  "../lib/claude-creds.js", "../lib/claude-models-credential.js", "../lib/codex-creds.js", "../lib/llm-endpoints.js", "../lib/local-harness.js",
  "../lib/mcp-connection-relay.js", "../lib/mcp-credential-vault.js", "../lib/model-credential-flows.js", "../lib/model-settings-audit.js",
  "../lib/org-scoped-slugs.js", "../lib/provider-credential-scope.js", "../lib/provider-credential-verify.js",
  "../lib/safe-fetch.js", "../lib/spaces-agent-client.js", "../lib/spaces-api.js", "../lib/spaces-kb.js",
  "../lib/subagent-resolver.js", "../redis.js", "../services/agent-index/index.js", "../tool-sync.js", "./tools.js",
]) {
  vi.doMock(path, () => m.stub());
}
const bot = {
  getWorkspaceIdForUser: async () => "ws-1",
  getAgentBotAuth: async () => ({ userId: "bot" }),
  spacesUserIdForClawUser: async (id: string) => id,
  spacesAppFetch: async () => ({ channelId: "dm-1" }),
  postAgentMessage: m.posted,
};
for (const path of ["../lib/spaces-bot.js", "../lib/spaces-db.js", "../lib/users-jit.js", "../surfaces/spaces/client.js", "../surfaces/spaces/post-message.js"]) vi.doMock(path, () => m.stub(bot));

const { default: exported, ...rest } = (await import("./agents.js")) as Record<string, unknown>;
const router = (rest["agentsRouter"] ?? exported) as { handle: (req: Request, res: Response, next: (err?: unknown) => void) => void };
const { errorMiddleware } = await import("../lib/http.js");
const { runAs } = await import("../acl/principal.js");
const { DataPlaneError } = await import("../lib/data-plane.js");

function call(method: string, url: string, body: Record<string, unknown> = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve) => {
    let status = 200;
    const req = { method, url, originalUrl: url, headers: {}, query: {}, body } as unknown as Request;
    const res = {
      status: (code: number) => ((status = code), res),
      setHeader: () => res,
      json: (payload: Record<string, unknown>) => (resolve({ status, body: payload }), res),
    } as unknown as Response;
    const asker = { kind: "user" as const, userId: "user-1", ids: ["user-1"], orgId: "org-1" };
    runAs(asker, () => router.handle(req, res, (err) => errorMiddleware(err, req, res, () => resolve({ status: 404, body: {} }))));
  });
}
const ask = (body: Record<string, unknown> = {}) => call("POST", "/helper/delegation-grants", { calleeSlug: "ledger", ...body });

const MARKER = `⟦text:t_${"a".repeat(24)}⟧`;
const reason = { box: { keyId: "k", epk: "e", sealed: "s" }, deviceSignature: "a.b.c" };
const text = () => (m.posted.mock.lastCall?.[1] as { markdownText: string }).markdownText;

beforeEach(() => {
  vi.clearAllMocks();
  m.storeText.mockReset();
  Object.assign(m, { calleeOwner: "user-2", grant: null });
});

describe("the reason for a delegation request", () => {
  it("is stored for the two agents, the grant holds its marker, and the message points to the page", async () => {
    m.storeText.mockResolvedValueOnce({ marker: MARKER });
    expect(await ask({ requestReason: reason })).toMatchObject({ status: 201, body: { data: { status: "pending", requestReason: MARKER } } });
    expect(m.storeText).toHaveBeenCalledWith({ orgId: "org-1", userId: "user-1" }, "delegation-reason", { orgId: "org-1", callerAgentId: "agent-1", calleeAgentId: "agent-2" }, reason, { base: undefined });
    await vi.waitFor(() => expect(m.posted).toHaveBeenCalled());
    expect(text()).toContain("They gave a reason: you can read it on the agent's page.");
    expect(text()).toContain("/claw/v3/agents/ledger");
    expect(text()).not.toContain("⟦");
  });

  it("is needed for another owner's agent only, and no reason makes no line about one", async () => {
    expect((await ask()).status).toBe(400);
    m.calleeOwner = "user-1";
    expect(await ask()).toMatchObject({ status: 201, body: { data: { status: "approved", requestReason: null } } });
    expect(m.storeText).not.toHaveBeenCalled();
    expect(m.posted).not.toHaveBeenCalled();
  });

  it("grants nothing when it is readable or too long", async () => {
    expect(await ask({ requestReason: "It knows the invoices." })).toMatchObject({ status: 400, body: { code: "seal-in-browser" } });
    m.storeText.mockRejectedValueOnce(new DataPlaneError(413, "refused", "text-too-long"));
    expect(await ask({ requestReason: reason })).toMatchObject({ status: 400, body: { error: "requestReason must be 1000 characters or less" } });
    m.storeText.mockRejectedValueOnce(new DataPlaneError(403, "refused", "text-not-allowed"));
    expect((await ask({ requestReason: reason })).status).toBe(403);
    expect(m.upsert).not.toHaveBeenCalled();
  });

  it("stays when the grant is asked for again without one, and no text is deleted with the grant", async () => {
    m.calleeOwner = "user-1";
    m.grant = { id: "grant-1", status: "approved", requestReason: MARKER };
    expect(await ask()).toMatchObject({ status: 201, body: { data: { requestReason: MARKER } } });
    expect((await call("DELETE", "/helper/delegation-grants/grant-1")).status).toBe(200);
    expect(m.deleteTexts).not.toHaveBeenCalled();
  });
});
