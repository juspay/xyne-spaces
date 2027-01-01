/**
 * The changes an admin approves with their passkey, for exactly that change (lib/admin-passkey.ts):
 * each route listed here is called without an approval, with one for another target, and with its own. Only the
 * last one changes anything. The data plane's admin-confirm is played here; its own rules are
 * tested with it.
 */
import crypto from "node:crypto";
import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { adminRoutes } from "../acl/admin-routes.testkit.js";
import { screenCalls } from "../acl/screen-calls.testkit.js";

type Approval = { action: string; target: string; role?: string };
type Row = Record<string, unknown>;

const m = vi.hoisted(() => {
  // Callable, and every property and result is another one: what a route file needs at import only.
  const anything: unknown = new Proxy(function () {}, {
    get: (_t, k) => (k === "then" || typeof k === "symbol" ? undefined : anything),
    apply: () => anything,
  });
  const stub = (extra: Record<string, unknown> = {}) =>
    new Proxy(extra, {
      has: (t, k) => k !== "then" && (k in t || typeof k === "string"),
      get: (t, k) => (k in t ? t[k as string] : k === "then" ? undefined : anything),
    });
  const state = {
    writes: [] as string[],
    approval: undefined as Approval | undefined,
    asked: [] as Approval[],
    rows: {} as Record<string, Row>,
    listed: new Set<string>(),
    audited: [] as string[],
    /** The person whose change fails while it runs. */
    fails: "",
    /** Why the data plane refuses a write. */
    refusal: "",
    /** Whether the caller is an admin of the org, besides an agent admin. */
    orgAdmin: true,
    /** Whether the agent's guard let the caller in as an admin, not as its contributor. */
    isAdmin: true,
  };
  const failing = (arg = "") => { if (state.refusal) throw Object.assign(new Error("refused"), { name: "DataPlaneError", status: 403, reason: state.refusal }); if (state.fails && arg.includes(state.fails)) throw new Error("database down"); };
  /** A model or repository: `find…` answers the row in state.rows, anything that changes is written down. */
  const table = (name: string) =>
    new Proxy({}, {
      get: (_t, method) => async (arg?: unknown) => {
        const op = String(method);
        if (op === "findMany") return state.rows[`${name}s`] ? [state.rows[`${name}s`]].flat() : [];
        if (op.startsWith("list")) return [];
        if (op.startsWith("find")) return state.rows[name] ?? null;
        if (op.startsWith("count")) return op === "count" ? 2 : 0;
        failing(JSON.stringify(arg));
        state.writes.push(`${name}.${op}`);
        return { count: 1, ...state.rows[name] };
      },
    });
  const tables = (): Row => new Proxy({} as Row, { get: (_t, name) => (name === "then" ? undefined : name === "$transaction" ? async (all: unknown[] | ((tx: unknown) => unknown)) => (typeof all === "function" ? all(tables()) : Promise.all(all)) : table(String(name))) });
  const write = (name: string, result: unknown = {}) => async (arg?: unknown) => { failing(JSON.stringify(arg)); state.writes.push(name); return result; };
  return { stub, state, table, tables, write };
});
const { state } = m;
type TwinChange = { userId: string; onSaved?: () => Promise<void> };

vi.mock("../db.js", () => ({ prisma: m.tables() }));
vi.mock("../repositories/index.js", () => m.stub(Object.fromEntries(
  ["agentRepository", "agentRequestRepository", "skillRepository", "userRoleRepository", "sharedProviderCredentialRepository", "agentProviderCredentialsRepository", "subagentDefinitionRepository", "subagentShareRepository", "userRepository", "agentShareRepository", "designSystemRepository"].map((name) => [name, m.table(name)]),
)));
vi.mock("../repositories/localHarnessRepository.js", () => m.stub({ localHarnessRepository: m.table("localHarnessRepository") }));
vi.mock("../middleware/agent-acl.js", () => m.stub({
  getRequesterId: () => "admin-1",
  requireRequester: () => "admin-1",
  getOrgId: () => "org-1",
  isOrgAdmin: async () => state.orgAdmin,
  isOrgOwner: async () => true,
  isAgentAdmin: async () => true,
  orgAdmins: async () => state.listed,
}));
vi.mock("../middleware/require-auth.js", () => m.stub({ verifiedUser: () => ({ userId: "admin-1", orgId: "org-1", via: "session" }) }));
vi.mock("../lib/data-plane.js", () => {
  class DataPlaneError extends Error {
    override readonly name = "DataPlaneError";
    constructor(readonly status: number, message: string, readonly reason?: string) { super(message); }
  }
  return m.stub({
    DataPlaneError,
    deviceCall: async (_op: string, _user: unknown, { action, target, role }: Approval) => {
      state.asked.push({ action, target, ...(role ? { role } : {}) });
      if (JSON.stringify(state.approval) !== JSON.stringify(state.asked.at(-1))) throw new DataPlaneError(403, "refused", "challenge-wrong-action");
      return { ok: true };
    },
    activateText: m.write("activateText"),
    rejectText: m.write("rejectText"),
    forgetConnectorAddress: m.write("forgetConnectorAddress"),
  });
});
vi.mock("../lib/model-credential-flows.js", async () => {
  const { z } = await import("zod");
  return m.stub({ SaveCredentialBody: z.looseObject({}), saveTypedKey: m.write("saveTypedKey", { ok: true }), startConnect: m.write("startConnect", { flow: "flow-1" }) });
});
vi.mock("../services/adminDigitalTwinControl.js", () => ({
  AdminDigitalTwinControlError: class extends Error {
    constructor(message: string, readonly status: number, readonly code: string) { super(message); }
  },
  parseAdminBackfillWindow: () => ({}),
  // The service calls onSaved once the change is saved.
  adminEnableDigitalTwin: async (input: TwinChange) => {
    const result = await m.write("twin.enable", { backfillJobIds: [] })(input);
    await input.onSaved?.();
    return result;
  },
  adminDisableDigitalTwin: m.write("twin.disable"),
  adminStartDigitalTwinBackfill: async (input: TwinChange) => {
    const result = await m.write("twin.backfill")(input);
    await input.onSaved?.();
    return result;
  },
  summarizeAdminBackfill: () => ({}),
}));
vi.mock("../lib/connector-credentials.js", () => ({ connectorBox: () => ({}), connectorIntake: async () => ({}), sealTypedConnector: m.write("sealTypedConnector") }));
vi.mock("../lib/llm-endpoints.js", () => m.stub({ setOrgCustomLlmEndpoints: m.write("setOrgCustomLlmEndpoints") }));
vi.mock("../lib/users-jit.js", () => m.stub({
  findUserByAnyId: async (id: string) => (id === "nobody" ? null : { id: id.startsWith("user-") ? id : "user-2", orgId: "org-1", email: "two@example.com" }),
  resolveCanonicalUserIdOrSelf: async (id: string) => id,
}));
vi.mock("../lib/connector-visibility.js", () => m.stub({ isBuiltInConnector: () => false, isUsableInOrg: () => true, isVisibleInOrg: () => true, clearConnectorTools: async () => undefined }));
vi.mock("../lib/connector-availability.js", () => m.stub({ orgCredentialsFallBack: () => true }));
vi.mock("../mcp/connector-definitions.js", () => m.stub());
vi.mock("../lib/audit.js", () => ({ writeAuditLog: async (row: { targetId: string }) => void state.audited.push(row.targetId) }));
vi.mock("../acl/guard.js", () => m.stub());
vi.mock("../acl/principal.js", async (original) => ({ ...(await original<object>()), principalOf: () => ({ kind: "user", userId: "admin-1", ids: ["admin-1"], orgId: "org-1" }) }));
vi.mock("../logger.js", () => ({ createTraceId: () => "trace-1", createLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) }));
for (const path of [
  "../config.js", "../crypto.js", "../redis.js", "../tool-sync.js", "../validation.js", "./texts.js", "./tools.js", "../mcp/runner.js",
  "../lib/mcp-restart-signal.js", "../lib/admin-org-scope.js",
  "../lib/spaces-db.js", "../lib/spaces-bot.js", "../lib/spaces-api.js", "../lib/spaces-kb.js", "../lib/spaces-agent-client.js", "../lib/service-assertion.js",
  "../lib/agent-draft-card.js", "../lib/agent-grants.js", "../lib/subagent-resolver.js", "../lib/claude-creds.js", "../lib/codex-creds.js",
  "../lib/claude-models-credential.js", "../lib/provider-credential-verify.js", "../lib/model-settings-audit.js", "../lib/mcp-connection-relay.js",
  "../lib/mcp-credential-vault.js", "../lib/safe-fetch.js", "../services/agent-index/index.js", "../agent-proactivity/card.js", "../agent-proactivity/config.js",
  "../awakening/lifecycle.js", "../middleware/pin-user-id-param.js", "../lib/llm-slot.js", "../lib/spaces-request-auth.js", "./oauth-token.js",
  "../repositories/localHarnessSessionRepository.js", "../lib/conversation-artifact-signals.js", "../lib/agent-run-health.js",
]) {
  vi.doMock(path, () => m.stub());
}

const { organizationsRouter } = await import("./organizations.js");
const { adminRouter } = await import("./admin.js");
const { adminDigitalTwinRouter } = await import("./admin-digital-twin.js");
const { agentsRouter } = await import("./agents.js");
const { skillsRouter } = await import("./skills.js");
const { serversRouter } = await import("./servers.js");
const { dailyBriefRouter } = await import("./daily-brief.js");
const { localHarnessRouter } = await import("./local-harness.js");
const { default: subagentsRouter } = await import("./subagents.js");
const { default: loopCommandsRouter } = await import("./loop-commands.js");
const { designSystemsRouter } = await import("./design-systems.js");
const { resolveCloneRequest } = await import("./agents.js");
const { settingsRouter } = await import("./settings.js");
const { errorMiddleware } = await import("../lib/http.js");

type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (req: Request, res: Response, next: (err?: unknown) => void) => unknown }> } };
type Sent = { params?: Record<string, string>; body?: unknown; query?: Record<string, string> };

/** Run the route's own handler (its guard is tested elsewhere); the approval goes in the header as the browser sends it. */
async function call(router: unknown, route: string, { params = {}, body = {}, query = {} }: Sent, approval?: Approval): Promise<{ status: number; body: Row }> {
  const [method, path] = route.split(" ") as [string, string];
  const layer = (router as { stack: Layer[] }).stack.find((l) => l.route?.path === path && l.route.methods[method.toLowerCase()]);
  if (!layer?.route) throw new Error(`no route ${route}`);
  state.approval = approval;
  const proof = { challenge: "Y2hhbA", assertion: { id: "aWQ", clientDataJSON: "Y2Q", authenticatorData: "YWQ", signature: "c2ln" } };
  const req = { method, params, body, query, agentContext: { agent: state.rows["agentRepository"], isAdmin: state.isAdmin }, headers: approval ? { "x-claw-admin-passkey": Buffer.from(JSON.stringify(proof)).toString("base64url") } : {} } as unknown as Request;
  return new Promise((resolve) => {
    let status = 200;
    const res = {
      headersSent: false,
      status(code: number) { status = code; return this; },
      json(sent: Row) { resolve({ status, body: sent }); return this; },
    } as unknown as Response;
    void Promise.resolve(layer.route!.stack.at(-1)!.handle(req, res, (err) => errorMiddleware(err, req, res, () => {}))).catch((err: unknown) => errorMiddleware(err, req, res, () => {}));
  });
}

const PROPOSED = { id: "req-1", status: "pending", requestType: "skill_update", skillId: "skill-1", proposedContent: "⟦text:t_0123456789abcdef01234567@9⟧", baseContentHash: "v:8" };
const SHARED_KEY = { id: "key-1", orgId: "org-1", provider: "codex", name: "Team" };
const CONNECTOR = { type: "acme", name: "Acme", url: "https://mcp.acme.example/sse", transport: "http", httpConfigTemplate: { url: "https://mcp.acme.example/sse", headers: {} } };
const sha256 = (text: string) => crypto.createHash("sha256").update(text).digest("hex");
const person = { id: "org-1", userId: "user-2" };
const twin = { userId: "user-2" };
const window = { from: "2026-12-01T00:00:00.000Z", to: "2026-12-30T00:00:00.000Z" };

type Case = [name: string, router: unknown, route: string, sent: Sent, approval: Approval, rows?: Record<string, Row>];
const org = (action: string, target: string): Approval => ({ action, target });
const agentAdmin = (action: string, target: string): Approval => ({ action, target, role: "agent-admin" });

const THEIRS = { id: "agent-1", orgId: "org-1", slug: "helper", name: "Helper", ownerUserId: "user-2" };
const LOOP = { id: "loop-1", name: "tidy", orgId: "org-1", createdByUserId: "user-2", skills: [], subagents: [], updatedAt: new Date() };
const GLOBAL_SKILL = { id: "skill-1", orgId: "org-1", slug: "report", scope: "global", ownerUserId: "user-2", content: "" };
const CLONE = { id: "req-1", orgId: "org-1", status: "pending", requestType: "clone", agentId: "agent-1", requesterId: "user-3", count: 1 };

const CASES: Case[] = [
  ["add a member", organizationsRouter, "POST /:id/members", { params: person, body: { userIdOrEmail: "two@example.com", role: "MEMBER" } }, org("org-member-add", "two@example.com MEMBER"), { orgMember: { leftAt: new Date() } }],
  ["change an admin to owner", organizationsRouter, "PATCH /:id/members/:userId", { params: person, body: { role: "OWNER" } }, org("org-member-role", "user-2 OWNER"), { orgMember: { role: "ADMIN", leftAt: null } }],
  ["make someone an agent admin", organizationsRouter, "PUT /:id/members/:userId/agent-admin", { params: person, body: { agentAdmin: true } }, org("agent-admin-add", "user-2"), { orgMember: { leftAt: null } }],
  ["stop someone being an agent admin", organizationsRouter, "PUT /:id/members/:userId/agent-admin", { params: person, body: { agentAdmin: false } }, org("agent-admin-remove", "user-2"), { orgMember: { leftAt: null } }],
  ["remove a member", organizationsRouter, "DELETE /:id/members/:userId", { params: person }, org("org-member-remove", "user-2"), { orgMember: { role: "MEMBER", leftAt: null } }],
  ["grant a role", adminRouter, "POST /roles", { body: { userId: "two@example.com", role: "SEARCH_EVAL_ACCESS" } }, org("role-grant", "two@example.com SEARCH_EVAL_ACCESS")],
  ["remove a role", adminRouter, "DELETE /roles/:userId", { params: twin, query: { role: "SEARCH_EVAL_ACCESS" } }, org("role-revoke", "user-2 SEARCH_EVAL_ACCESS")],
  ["change the AI endpoint policy", adminRouter, "PUT /llm-endpoints/policy", { body: { customEndpoints: true } }, org("custom-llm-endpoints", "on")],
  ["save the org's shared connection", adminRouter, "PUT /mcp-servers/:type/global-credentials", { params: { type: "grafana" } }, org("org-connection-save", "grafana"), { organization: { id: "org-1" }, mcpServer: { id: "server-1", type: "grafana" } }],
  ["delete the org's shared connection", adminRouter, "DELETE /mcp-servers/:type/global-credentials", { params: { type: "grafana" } }, org("org-connection-remove", "grafana"), { mcpServer: { id: "server-1", type: "grafana" } }],
  ["bind a shared key", adminRouter, "POST /provider-credentials/:id/bind", { params: { id: "key-1" }, body: { agentId: "agent-1", model: "gpt-5" } }, agentAdmin("shared-key-bind", "key-1 agent-1 gpt-5 -"), { sharedProviderCredentialRepository: SHARED_KEY, agent: { id: "agent-1", orgId: "org-1", slug: "helper" } }],
  ["unbind a shared key", adminRouter, "POST /provider-credentials/:id/unbind", { params: { id: "key-1" }, body: { agentId: "agent-1" } }, agentAdmin("shared-key-unbind", "key-1 agent-1"), { sharedProviderCredentialRepository: SHARED_KEY }],
  ["delete a shared key", adminRouter, "DELETE /provider-credentials/:id", { params: { id: "key-1" } }, agentAdmin("shared-key-delete", "key-1"), { sharedProviderCredentialRepository: SHARED_KEY }],
  ["turn on someone's twin", adminDigitalTwinRouter, "POST /users/:userId/enable", { params: twin }, org("digital-twin-enable", "user-2"), { user: { id: "user-2" } }],
  ["turn on someone's twin with a backfill", adminDigitalTwinRouter, "POST /users/:userId/enable", { params: twin, body: { backfill: window } }, org("digital-twin-enable", `user-2 ${window.from} ${window.to}`), { user: { id: "user-2" } }],
  ["turn off someone's twin", adminDigitalTwinRouter, "POST /users/:userId/disable", { params: twin }, org("digital-twin-disable", "user-2"), { user: { id: "user-2" } }],
  ["backfill someone's twin", adminDigitalTwinRouter, "POST /users/:userId/backfill", { params: twin, body: { backfill: window } }, org("digital-twin-backfill", `user-2 ${window.from} ${window.to}`), { user: { id: "user-2" } }],
  ["approve a request for an agent", agentsRouter, "POST /requests/:requestId/approve", { params: { requestId: "req-1" } }, agentAdmin("request-approve", "push_to_global agent agent-1 helper"), { agentRequestRepository: { id: "req-1", status: "pending", requestType: "push_to_global", targetType: "agent", agentId: "agent-1" }, agentRepository: { id: "agent-1", orgId: "org-1", slug: "helper" } }],
  ["approve a request for a skill", agentsRouter, "POST /requests/:requestId/approve", { params: { requestId: "req-1" } }, agentAdmin("request-approve", "push_to_global skill skill-1 report"), { agentRequestRepository: { id: "req-1", status: "pending", requestType: "push_to_global", targetType: "skill", skillId: "skill-1" }, skillRepository: { id: "skill-1", orgId: "org-1", slug: "report" } }],
  ["add another person's agent to an agent's shared key", agentsRouter, "POST /:slug/provider-credentials/:provider/share", { params: { slug: "helper", provider: "codex" }, body: { agentIds: ["agent-2", "agent-3"] } }, org("shared-key-share", `agent-1 helper codex 2 ${sha256("agent-2\nagent-3")}`), { agentProviderCredentials: { sharedCredentialId: "key-1" }, sharedProviderCredentialRepository: SHARED_KEY, agents: { ownerUserId: "user-2" }, agent: { id: "agent-2", orgId: "org-1", ownerUserId: "user-2", slug: "two" }, agentRepository: { id: "agent-1", orgId: "org-1", slug: "helper" } }],
  ["add another person's agent to one's own shared key", settingsRouter, "POST /provider-credentials/:provider/share", { params: { provider: "codex" }, body: { agentIds: ["agent-2"] } }, agentAdmin("shared-key-share", `own codex 1 ${sha256("agent-2")}`), { user: { orgId: "org-1" }, userProviderCredentials: { sharedCredentialId: "key-1" }, sharedProviderCredentialRepository: SHARED_KEY, agents: { ownerUserId: "user-2" }, agent: { id: "agent-2", orgId: "org-1", ownerUserId: "user-2", slug: "two" } }],
  ["delete another person's agent", agentsRouter, "DELETE /:slug", { params: { slug: "helper" } }, agentAdmin("agent-delete", "agent-1 helper"), { agentRepository: { id: "agent-1", orgId: "org-1", slug: "helper", name: "Helper", ownerUserId: "user-2" } }],
  ["turn off another person's skill that everyone uses", skillsRouter, "PUT /:slug", { params: { slug: "report" }, body: { enabled: false } }, agentAdmin("skill-edit", `skill-1 report ${sha256('{"enabled":false}')}`), { skillRepository: GLOBAL_SKILL }],
  ["change its files", skillsRouter, "PUT /:slug/files", { params: { slug: "report" }, body: { files: [{ relativePath: "a.txt", content: "A" }] } }, agentAdmin("skill-files", `skill-1 report ${sha256('[{"relativePath":"a.txt","content":"A"}]')}`), { skillRepository: GLOBAL_SKILL }],
  ["delete another person's skill", skillsRouter, "DELETE /:slug", { params: { slug: "report" } }, agentAdmin("skill-delete", "skill-1 report"), { skillRepository: { id: "skill-1", orgId: "org-1", slug: "report", ownerUserId: "user-2" } }],
  ["change another person's connector", serversRouter, "POST /", { body: CONNECTOR }, org("mcp-connector-edit", "acme"), { mcpServer: { id: "server-1", type: "acme", custom: { orgId: "org-1", ownerUserId: "user-2", updatedAt: new Date() } } }],
  ["promote an agent", agentsRouter, "POST /:slug/promote", { params: { slug: "helper" } }, agentAdmin("agent-promote", "agent-1 helper"), { agentRepository: { id: "agent-1", orgId: "org-1", slug: "helper", scope: "personal", skills: [], tools: [] } }],
  ["demote an agent", agentsRouter, "POST /:slug/demote", { params: { slug: "helper" } }, agentAdmin("agent-demote", "agent-1 helper"), { agentRepository: { id: "agent-1", orgId: "org-1", slug: "helper", scope: "global", skills: [], tools: [] } }],
  ["promote a skill", skillsRouter, "POST /:slug/promote", { params: { slug: "report" } }, agentAdmin("skill-promote", "skill-1 report"), { skillRepository: { id: "skill-1", orgId: "org-1", slug: "report", scope: "personal" } }],
  ["demote a skill", skillsRouter, "POST /:slug/demote", { params: { slug: "report" } }, agentAdmin("skill-demote", "skill-1 report"), { skillRepository: { id: "skill-1", orgId: "org-1", slug: "report", scope: "global" } }],
  ["update a skill everyone uses", skillsRouter, "POST /skill-update-requests/:requestId/approve", { params: { requestId: "req-1" }, body: { deviceSignature: "sig" } }, agentAdmin("skill-update-approve", "skill-1 report t_0123456789abcdef01234567@9"), { agentRequestRepository: PROPOSED, skillRepository: { id: "skill-1", orgId: "org-1", slug: "report", scope: "global" } }],
  ["delete another person's connector", serversRouter, "DELETE /:id", { params: { id: "server-1" } }, org("mcp-connector-delete", "acme"), { mcpServer: { id: "server-1", type: "acme", custom: { orgId: "org-1", ownerUserId: "user-2" } } }],
  ["choose the daily brief's agent", dailyBriefRouter, "PUT /settings", { body: { agentSlug: "helper" } }, agentAdmin("daily-brief-agent", "agent-1 helper"), { agent: { id: "agent-1", slug: "helper", enabled: true } }],
  ["hand another person's agent to someone", agentsRouter, "POST /:slug/transfer-ownership", { params: { slug: "helper" }, body: { newOwnerUserId: "user-3" } }, agentAdmin("agent-transfer", "agent-1 helper user-3"), { agentRepository: THEIRS }],
  ["approve a copy of another person's agent", agentsRouter, "POST /clone-requests/:requestId/approve", { params: { requestId: "req-1" } }, agentAdmin("clone-approve", "agent-1 helper user-3"), { agentRequestRepository: CLONE, agentRepository: THEIRS }],
  ["use another person's shared key for one's own agent", agentsRouter, "POST /:slug/provider-credentials/:provider/share", { params: { slug: "helper", provider: "codex" }, body: { agentIds: ["agent-2"] } }, org("shared-key-share", `agent-1 helper codex 1 ${sha256("agent-2")}`), { agentRepository: THEIRS, agentProviderCredentials: { sharedCredentialId: "key-1" }, sharedProviderCredentialRepository: SHARED_KEY, agents: { ownerUserId: "admin-1" }, agent: { id: "agent-2", orgId: "org-1", ownerUserId: "admin-1" } }],
  ["take another person's agent off a shared key", agentsRouter, "DELETE /:slug/provider-credentials/:provider", { params: { slug: "helper", provider: "codex" } }, agentAdmin("shared-key-unbind", "key-1 agent-1"), { agentRepository: THEIRS, agentProviderCredentialsRepository: { sharedCredentialId: "key-1" } }],
  ["give another person's agent a key of its own instead of the shared one", agentsRouter, "POST /:slug/provider-credentials", { params: { slug: "helper" }, body: { provider: "codex", key: {} } }, agentAdmin("shared-key-unbind", "key-1 agent-1"), { agentRepository: THEIRS, agentProviderCredentialsRepository: { sharedCredentialId: "key-1" } }],
  ...(["codex/oauth/start", "claude/oauth/start", "copilot/github-login"].map((start) => [`connect an account for it: ${start}`, agentsRouter, `POST /:slug/provider-credentials/${start}`, { params: { slug: "helper" } }, agentAdmin("shared-key-unbind", "key-1 agent-1"), { agentRepository: THEIRS, agentProviderCredentialsRepository: { sharedCredentialId: "key-1" } }] as Case)),
  ["delete another person's subagent", subagentsRouter, "DELETE /:name", { params: { name: "digger" } }, agentAdmin("subagent-delete", "sub-1 digger"), { subagentDefinitionRepository: { id: "sub-1", orgId: "org-1", createdByUserId: "user-2" } }],
  ["make someone an editor of another person's subagent", subagentsRouter, "POST /:name/shares", { params: { name: "digger" }, body: { userIdOrEmail: "two@example.com", role: "EDITOR" } }, agentAdmin("subagent-share", "sub-1 digger two@example.com EDITOR"), { subagentDefinitionRepository: { id: "sub-1", orgId: "org-1", createdByUserId: "user-9" }, userRepository: { id: "user-2", orgId: "org-1" }, subagentShareRepository: { user: {} } }],
  ["make someone an editor of another person's agent", agentsRouter, "POST /:slug/shares", { params: { slug: "helper" }, body: { userId: "user-3", role: "EDITOR" } }, agentAdmin("agent-share", "agent-1 helper user-3 EDITOR"), { agentRepository: THEIRS }],
  ["publish another person's loop command", loopCommandsRouter, "POST /:id/publish", { params: { id: "loop-1" }, body: { published: true } }, agentAdmin("loop-command-publish", "loop-1 tidy"), { loopCommandDefinition: LOOP }],
  ["unpublish another person's loop command", loopCommandsRouter, "POST /:id/publish", { params: { id: "loop-1" }, body: { published: false } }, agentAdmin("loop-command-unpublish", "loop-1 tidy"), { loopCommandDefinition: LOOP }],
  ["delete another person's loop command", loopCommandsRouter, "DELETE /:id", { params: { id: "loop-1" } }, agentAdmin("loop-command-delete", "loop-1 tidy"), { loopCommandDefinition: { id: "loop-1", name: "tidy", createdByUserId: "user-2" } }],
  ["delete another person's design system", designSystemsRouter, "DELETE /:id", { params: { id: "ds-1" } }, agentAdmin("design-system-delete", "ds-1"), { designSystemRepository: { id: "ds-1", name: "Brand", createdBy: "user-2" } }],
  ["change the local harness mode", localHarnessRouter, "PUT /workspace-settings", { body: { mode: "all" } }, org("local-harness-mode", "all")],
];

/** What both screens' shared table has, and makes of the same request (packages/xyne-claw-shared/browser/admin-approval.ts); by URL, as it isn't part of this package. */
const { adminChange, CHANGES } = (await import(new URL("../../../../../packages/xyne-claw-shared/browser/admin-approval.ts", import.meta.url).href)) as {
  adminChange: (answer: unknown, request: { method: string; url: string; body?: unknown; shown?: object; approves?: string }) => Promise<{ role: string; action: string; target: string; words: string }>;
  CHANGES: Record<string, { on: readonly string[] }>;
};
const MOUNTED = new Map<unknown, string>([
  [organizationsRouter, "/organizations"], [adminRouter, "/admin"], [adminDigitalTwinRouter, "/admin/digital-twin"], [agentsRouter, "/agents"], [skillsRouter, "/skills"], [serversRouter, "/servers"],
  [dailyBriefRouter, "/daily-brief"], [localHarnessRouter, "/local-harness"], [subagentsRouter, "/subagents"], [loopCommandsRouter, "/loop-commands"], [designSystemsRouter, "/design-systems"], [settingsRouter, "/settings"],
]);
/** The request as a page sends it, with the row the page shows. */
function sentBy(router: unknown, route: string, { params = {}, body, query = {} }: Sent, shown?: object) {
  const [method, path] = route.split(" ") as [string, string];
  const url = `https://claw.example/claw/api/v1${MOUNTED.get(router)}${path.replace(/:(\w+)/g, (_m, name: string) => encodeURIComponent(params[name]!)).replace(/\/$/, "")}?${new URLSearchParams(query)}`;
  return { method, url, ...(body ? { body: JSON.stringify(body) } : {}), ...(shown ? { shown } : {}) };
}
const names = { "agent-2": "two", "agent-3": "three", "user-2": "Two", "user-3": "Three" };
const AGENT = { id: "agent-1", slug: "helper" };
const SKILL = { id: "skill-1", slug: "report" };
const LOOP_ROW = { id: "loop-1", name: "tidy" };
const REQUEST = { requestType: "push_to_global", agentId: "agent-1", agentSlug: "helper", skillId: "skill-1", skillSlug: "report" };
/** The row a page shows with each case below. */
const SHOWN: Record<string, object> = {
  "agent-delete": AGENT, "agent-promote": AGENT, "agent-demote": AGENT, "agent-share": AGENT, "agent-transfer": AGENT,
  "skill-edit": SKILL, "skill-files": SKILL, "skill-delete": SKILL,
  "clone-approve": { ...REQUEST, requesterId: "user-3" },
  "skill-update-approve": { ...REQUEST, proposedTextKey: "t_0123456789abcdef01234567@9" },
  "shared-key-unbind": { ...AGENT, sharedCredentialId: "key-1" },
  "subagent-delete": { id: "sub-1", name: "digger" }, "subagent-share": { id: "sub-1", name: "digger" },
  "loop-command-publish": LOOP_ROW, "loop-command-unpublish": LOOP_ROW, "loop-command-delete": LOOP_ROW,
  "mcp-connector-delete": { type: "acme" },
};
/** Asked for by the API alone: no screen has them, so the shared table refuses them. */
const NO_SCREEN = ["change the AI endpoint policy", "bind a shared key", "unbind a shared key", "delete a shared key", "promote a skill", "demote a skill", "choose the daily brief's agent", "delete another person's design system", "change the local harness mode"];

beforeEach(() => {
  Object.assign(state, { writes: [], asked: [], approval: undefined, rows: {}, listed: new Set(), audited: [], fails: "", refusal: "", orgAdmin: true, isAdmin: true });
});

describe("an admin's change", () => {
  it.each(CASES)("%s: only with the passkey's approval of exactly that", async (_name, router, route, sent, approval, rows = {}) => {
    state.rows = rows;

    const without = await call(router, route, sent);
    expect(without).toMatchObject({ status: 403, body: { error: "admin-passkey-required", role: "org-admin", ...approval } });
    const other = await call(router, route, sent, { ...approval, target: `${approval.target}-other` });
    expect(other).toMatchObject({ status: 403, body: { error: "challenge-wrong-action" } });
    expect(state.writes).toEqual([]);
    expect(state.audited).toEqual([]);

    const approved = await call(router, route, sent, approval);
    expect(approved.status, JSON.stringify(approved.body)).toBeLessThan(300);
    expect(state.writes).not.toEqual([]);
    expect(state.asked).toEqual([approval, approval]);
  });
});

describe("what the screens ask the passkey for", () => {
  it.each(CASES)("%s: the shared table makes the same target from the request", async (name, router, route, sent, approval, rows = {}) => {
    state.rows = rows;
    const { body: answer } = await call(router, route, sent);
    const shown = approval.action === "request-approve" ? { ...REQUEST, targetType: approval.target.split(" ")[1] }
      : approval.action === "shared-key-share" ? { ...(router === agentsRouter ? AGENT : {}), names }
      : SHOWN[approval.action];
    const asked = adminChange(answer, { ...sentBy(router, route, sent, shown), approves: approval.action });
    if (NO_SCREEN.includes(name)) await expect(asked).rejects.toThrow("challenge-wrong-action");
    else expect(await asked).toMatchObject({ role: "org-admin", ...approval });
  });
});

/** The routes that can ask, with the actions they ask for: `POST /agents/:slug/promote`. */
const LISTS: [router: unknown, route: string, action: string][] = [
  [organizationsRouter, "POST /:id/members/list", "org-member-add-list"],
  ...["enable", "disable", "backfill"].map((change): [unknown, string, string] => [adminDigitalTwinRouter, "POST /users/list", `digital-twin-${change}-list`]),
  [adminRouter, "POST /mcp-servers/:type/revoke-credentials", "mcp-connector-revoke"],
  [serversRouter, "POST /publish-requests/:id/approve", "mcp-connector-approve"],
];
const ASKING = [...CASES.map(([, router, route, , { action }]) => [router, route, action] as const), ...LISTS].map(([router, route, action]) => {
  const [verb, at] = route.split(" ") as [string, string];
  return { verb, route: `${MOUNTED.get(router)}${at}`.replace(/\/$/, ""), at, action };
});

describe("the calls both screens make", () => {
  it("are checked against every route that asks", () => {
    const asks = adminRoutes([], "lib/admin-passkey.ts#requireAdminPasskey", "lib/audit.ts#writeAuditLog", []).filter((r) => r.asks).map((r) => `${r.verb} ${r.path}`);
    expect(asks.length).toBeGreaterThan(40);
    expect(asks.filter((route) => !ASKING.some((a) => `${a.verb} ${a.at}` === route))).toEqual([]);
  });

  it("name every approval the route can ask for, and the shared table has it for that route", () => {
    const calls = screenCalls();
    expect(calls.filter((c) => c.named).length).toBeGreaterThan(55);
    const wrong: string[] = [];
    const used = new Set<string>();
    for (const { verb, route, action } of ASKING) {
      for (const call of calls.filter((c) => (!c.methods.length || c.methods.includes(verb)) && c.isFor(route))) {
        const on = (CHANGES[action]?.on ?? []).map((r) => r.split("?")[0]!.replace(/:\w+/g, ":"));
        const known = on.some((r) => new RegExp(`^${r.replace(/:/g, "[^/]+")}$`).test(`${verb} ${route}`));
        if (call.approves(action) && known) used.add(call.at);
        else wrong.push(`${call.at} ${verb} ${route}: ${action}`);
      }
    }
    expect(wrong.map((w) => w.replace(/:\d+ /, " ")).sort()).toEqual([
      // Its page asks for the passkey first: the data plane keeps that approval's address.
      "dashboard/src/services/claw/clawAdminService.ts POST /servers/publish-requests/:id/approve: mcp-connector-approve",
      // Creating a connector asks nothing: only changing another person's does, on the same route.
      "dashboard/src/services/claw/clawMcpService.ts POST /servers: mcp-connector-edit",
    ]);
    expect(calls.filter((c) => c.named && !used.has(c.at)).map((c) => c.at), "names an approval, but calls no route that asks").toEqual([]);
    expect(calls.filter((c) => c.unread && !c.methods.every((v) => v === "GET")).map((c) => c.at), "its path can't be read").toEqual([]);
  }, 60_000);
});

describe("a change to several people", () => {
  const LIST = `2 ${sha256("user-2\nuser-3")}`;
  const members = { route: "POST /:id/members/list", params: { id: "org-1" }, rows: { orgMember: { leftAt: new Date() } } };
  const add = (people: unknown, role = "MEMBER", approval?: Approval, query = {}) => {
    state.rows = members.rows;
    return call(organizationsRouter, members.route, { params: members.params, body: { people, role }, query }, approval);
  };
  const twins = (change: string, userIds: unknown, approval?: Approval, extra: Row = {}) => {
    state.rows = { users: [{ id: "user-2", name: "Two", digitalTwinEnabled: change !== "enable" }, { id: "user-3", name: "Three", digitalTwinEnabled: change !== "enable" && !extra["off"] }] as unknown as Row };
    return call(adminDigitalTwinRouter, "POST /users/list", { body: { change, userIds, ...extra } }, approval);
  };
  const dates = `${window.from} ${window.to}`;
  const both = ["user-3", "user-2"];

  it.each([
    ["add members", (a?: Approval, who = both) => add(who, "MEMBER", a), org("org-member-add-list", `MEMBER ${LIST}`)],
    ["turn on twins", (a?: Approval, who = both) => twins("enable", who, a), org("digital-twin-enable-list", LIST)],
    ["turn on twins with a backfill", (a?: Approval, who = both) => twins("enable", who, a, { backfill: window }), org("digital-twin-enable-list", `${LIST} ${dates}`)],
    ["turn off twins", (a?: Approval, who = both) => twins("disable", who, a), org("digital-twin-disable-list", LIST)],
    ["backfill twins", (a?: Approval, who = both) => twins("backfill", who, a, { backfill: window }), org("digital-twin-backfill-list", `${LIST} ${dates}`)],
  ])("%s: one approval of exactly these people and this change", async (name, send, approval) => {
    const { status, body: answer } = await send();
    expect({ status, answer }).toMatchObject({ status: 403, answer: { error: "admin-passkey-required", ...approval } });
    const change = approval.action.split("-")[2];
    const page = name === "add members"
      ? sentBy(organizationsRouter, members.route, { params: members.params, body: { people: both, role: "MEMBER" } }, { names })
      : sentBy(adminDigitalTwinRouter, "POST /users/list", { body: { change, userIds: both, ...(name.includes("backfill") ? { backfill: window } : {}) } }, { names });
    const asked = await adminChange(answer, { ...page, approves: approval.action });
    expect(asked).toMatchObject(approval);
    expect(asked.words).toContain("2 people");
    expect(asked.words).toContain("Three, Two");
    const other = `2 ${sha256("user-2\nuser-4")}`;
    expect((await send({ ...approval, target: approval.target.replace(LIST, other) })).status).toBe(403);
    expect((await send({ ...approval, action: "digital-twin-other-list" })).status).toBe(403);
    expect(state.writes).toEqual([]);
    expect(state.audited).toEqual([]);

    expect(await send(approval)).toMatchObject({ status: 200, body: { data: { results: [{ id: "user-3", ok: true }, { id: "user-2", ok: true }] } } });
    expect(state.audited.sort()).toEqual(["user-2", "user-3"]);

    // One fails while it runs: the other goes on, and only what happened is written down.
    Object.assign(state, { audited: [], fails: "user-3" });
    expect(await send(approval)).toMatchObject({ status: 200, body: { data: { results: [{ id: "user-3", ok: false, error: expect.any(String) }, { id: "user-2", ok: true }] } } });
    expect(state.audited).toEqual(["user-2"]);
  });

  it("changes nothing, and asks for no passkey, when one of them can't be changed or the list isn't one", async () => {
    const many = Array.from({ length: 101 }, (_, i) => `user-${i}`);
    expect(await add(["user-2", "nobody"])).toMatchObject({ status: 409, body: { error: expect.stringContaining("Nobody was added. nobody:") } });
    expect((await add(["user-2", "two@example.com"])).status).toBe(409);
    expect(await twins("enable", [...both, "user-9"])).toMatchObject({ status: 404 });
    expect(await twins("backfill", both, undefined, { backfill: window, off: true })).toMatchObject({ status: 409, body: { error: expect.stringContaining("Three") } });
    for (const list of [undefined, [], "user-2", [3], ["user-2", "user-2"], many]) {
      expect((await add(list)).status).toBe(400);
      expect((await twins("disable", list)).status).toBe(400);
    }
    expect((await add(many)).body["error"]).toBe("At most 100 people at a time. Choose fewer.");
    expect((await twins("reset", both)).status).toBe(400);
    expect(state.asked).toEqual([]);
    expect(state.writes).toEqual([]);
  });

  it("adds admins only once all of them are on the org's list of admins", async () => {
    expect(await add(both, "ADMIN", undefined, { check: "1" })).toMatchObject({ status: 200, body: { data: { userIds: both } } });
    state.listed = new Set(["user-2"]);
    expect((await add(both, "ADMIN")).status).toBe(409);
    expect(state.writes).toEqual([]);
    state.listed.add("user-3");
    expect((await add(both, "ADMIN")).status).toBe(200);
    expect(state.asked).toEqual([]);
    expect(state.audited.sort()).toEqual(["user-2", "user-3"]);
  });
});

describe("what an approval isn't asked for, or doesn't cover", () => {
  it("a write the data plane refuses keeps its reason", async () => {
    state.refusal = "signature-expired";
    const refused = { status: 403, body: { code: "signature-expired" } };
    state.rows = { skillRepository: { ...GLOBAL_SKILL, ownerUserId: "admin-1" } };
    expect(await call(skillsRouter, "PUT /:slug/files", { params: { slug: "report" }, body: { files: [{ relativePath: "a.txt", content: "A" }] } })).toMatchObject(refused);
    state.rows = { agentRepository: { ...THEIRS, ownerUserId: "admin-1" }, agentProviderCredentials: { sharedCredentialId: "key-1" }, sharedProviderCredentialRepository: SHARED_KEY, agents: { ownerUserId: "admin-1" }, agent: { id: "agent-2", slug: "two", orgId: "org-1", ownerUserId: "admin-1" } };
    expect(await call(agentsRouter, "POST /:slug/provider-credentials/:provider/share", { params: { slug: "helper", provider: "codex" }, body: { agentIds: ["agent-2"] } })).toMatchObject(refused);
  });

  it("copying a key approves the copy alone: other people's agents are confirmed before they get it", async () => {
    const sent = { params: { slug: "helper", provider: "codex" }, body: { agentIds: ["agent-2"], sharedId: "key-1", approval: {} } };
    const own = { ...THEIRS, ownerUserId: "admin-1" };
    const key = { encryptedKey: "k", sharedCredentialId: null };
    const common = { agentRepository: own, user: { orgId: "org-1" }, sharedProviderCredentialRepository: SHARED_KEY, agentProviderCredentials: key, userProviderCredentials: key };
    const bound = () => state.writes.filter((w) => w === "agentProviderCredentialsRepository.bindShared").length;
    for (const [router, route, from, approval] of [
      [agentsRouter, "POST /:slug/provider-credentials/:provider/share", 1, org("shared-key-share", `agent-1 helper codex 1 ${sha256("agent-2")}`)],
      [settingsRouter, "POST /provider-credentials/:provider/share", 0, agentAdmin("shared-key-share", `own codex 1 ${sha256("agent-2")}`)],
    ] as const) {
      state.writes = [];
      state.rows = { ...common, agents: { ownerUserId: "user-2" }, agent: { id: "agent-2", slug: "two", orgId: "org-1", ownerUserId: "user-2" } };
      expect(await call(router, route, sent)).toMatchObject({ status: 403, body: { error: "admin-passkey-required" } });
      expect(bound()).toBe(from); // only the agent the key came from
      expect((await call(router, route, sent, approval)).status).toBe(200);
      expect(bound()).toBe(2 * from + 1);
      // One's own agents need no more than the copy's approval.
      state.asked = [];
      state.rows = { ...common, agents: { ownerUserId: "admin-1" }, agent: { id: "agent-2", slug: "two", orgId: "org-1", ownerUserId: "admin-1" } };
      expect((await call(router, route, sent)).status).toBe(200);
      expect(state.asked).toEqual([]);
    }
  });

  it("an agent admin who isn't an org admin can't add other people's agents to an agent's key: said before anything is asked or copied", async () => {
    state.orgAdmin = false;
    state.rows = { agentRepository: { ...THEIRS, ownerUserId: "admin-1" }, agentProviderCredentials: { encryptedKey: "k", sharedCredentialId: null }, agents: { ownerUserId: "user-2" } };
    expect(await call(agentsRouter, "POST /:slug/provider-credentials/:provider/share", { params: { slug: "helper", provider: "codex" }, body: { agentIds: ["agent-2"] } })).toMatchObject({ status: 403, body: { error: "Only an org admin can add other people's agents. Choose your own." } });
    expect(state.writes).toEqual([]);
  });

  it("the owner until now stays an editor when an admin hands their agent over", async () => {
    state.rows = { agentRepository: THEIRS };
    expect((await call(agentsRouter, "POST /:slug/transfer-ownership", { params: { slug: "helper" }, body: { newOwnerUserId: "user-3", keepPreviousOwnerAsEditor: false } })).status).toBe(400);
    expect(state.asked).toEqual([]);
  });

  it("an approval names the agent, not only its handle: one given for the agent that had it before is refused", async () => {
    state.rows = { agentRepository: { ...THEIRS, id: "agent-9" } };
    for (const [route, action] of [["DELETE /:slug", "agent-delete"], ["POST /:slug/transfer-ownership", "agent-transfer"], ["POST /:slug/shares", "agent-share"]] as const) {
      const more = { "agent-delete": "", "agent-transfer": " user-3", "agent-share": " user-3 EDITOR" }[action];
      const sent = { params: { slug: "helper" }, body: { newOwnerUserId: "user-3", userId: "user-3", role: "EDITOR" } };
      expect(await call(agentsRouter, route, sent, agentAdmin(action, `agent-1 helper${more}`))).toMatchObject({ status: 403, body: { error: "challenge-wrong-action" } });
    }
    expect(state.writes).toEqual([]);
  });

  it("a card in Spaces lets only the owner approve a copy", async () => {
    state.rows = { agentRequestRepository: CLONE, agentRepository: THEIRS };
    expect(await resolveCloneRequest("req-1", "admin-1", "approve")).toMatchObject({ ok: false, code: 403 });
    expect(state.writes).toEqual([]);
    expect(await resolveCloneRequest("req-1", "user-2", "approve")).toMatchObject({ ok: true, status: "approved" });
  });

  it("a proposed skill text isn't approved here", async () => {
    state.rows = { agentRequestRepository: { id: "req-1", status: "pending", requestType: "skill_update", targetType: "skill", skillId: "skill-1" }, skillRepository: { id: "skill-1", orgId: "org-1", slug: "report" } };
    expect((await call(agentsRouter, "POST /requests/:requestId/approve", { params: { requestId: "req-1" } })).status).toBe(400);
    expect(state.writes).toEqual([]);
  });

  it("someone on the org's list of admins isn't added as a plain member", async () => {
    state.listed = new Set(["user-3"]);
    state.rows = { orgMember: { leftAt: new Date() } };
    expect(await call(organizationsRouter, "POST /:id/members", { params: person, body: { userIdOrEmail: "user-3" } })).toMatchObject({ status: 409, body: { error: "Already approved as an admin. Add them as an admin." } });
    expect((await call(organizationsRouter, "POST /:id/members/list", { params: person, body: { people: ["user-2", "user-3"] } })).status).toBe(409);
    expect(state.asked).toEqual([]);
    expect(state.writes).toEqual([]);
  });

  it("turning on twins that are on already changes nothing", async () => {
    state.rows = { users: [{ id: "user-2", digitalTwinEnabled: true }, { id: "user-3", digitalTwinEnabled: false }] as unknown as Row };
    const target = `2 ${sha256("user-2\nuser-3")}`;
    expect((await call(adminDigitalTwinRouter, "POST /users/list", { body: { change: "enable", userIds: ["user-2", "user-3"] } }, org("digital-twin-enable-list", target))).status).toBe(200);
    expect(state.audited).toEqual(["user-3"]);
  });

  it("a model or effort that isn't one word can't be bound", async () => {
    state.rows = { sharedProviderCredentialRepository: SHARED_KEY, agent: { id: "agent-2", orgId: "org-1" } };
    for (const body of [{ model: "a b" }, { model: "-" }, { reasoningEffort: "-" }]) {
      expect((await call(adminRouter, "POST /provider-credentials/:id/bind", { params: { id: "key-1" }, body: { agentId: "agent-2", ...body } })).status).toBe(400);
    }
  });
});

describe("what needs no passkey here", () => {
  const free = async (router: unknown, route: string, sent: Sent, rows: Record<string, Row>) => {
    state.rows = rows;
    const answer = await call(router, route, sent);
    expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
    expect(state.asked).toEqual([]);
  };

  it("becoming or stopping being an admin: the change of the org's list of admins was approved", async () => {
    state.listed = new Set(["user-2"]);
    await free(organizationsRouter, "POST /:id/members", { params: person, body: { userIdOrEmail: "user-2", role: "ADMIN" } }, { orgMember: { leftAt: new Date() } });
    await free(organizationsRouter, "PATCH /:id/members/:userId", { params: person, body: { role: "ADMIN" } }, { orgMember: { role: "MEMBER", leftAt: null } });
    state.listed = new Set();
    await free(organizationsRouter, "PATCH /:id/members/:userId", { params: person, body: { role: "MEMBER" } }, { orgMember: { role: "ADMIN", leftAt: null } });
    await free(organizationsRouter, "DELETE /:id/members/:userId", { params: person }, { orgMember: { role: "ADMIN", leftAt: null } });
    expect(state.writes.length).toBeGreaterThan(3);
  });

  it("asks for an owner's own approval: the list only says who is an admin", async () => {
    state.listed = new Set(["user-2"]);
    state.rows = { orgMember: { role: "MEMBER", leftAt: null } };
    expect(await call(organizationsRouter, "PATCH /:id/members/:userId", { params: person, body: { role: "OWNER" } })).toMatchObject({ status: 403, body: { error: "admin-passkey-required" } });
    expect(state.writes).toEqual([]);
  });

  it("asking whether a change is allowed, which changes nothing", async () => {
    const check = { check: "1" };
    await free(organizationsRouter, "POST /:id/members", { params: person, body: { userIdOrEmail: "two@example.com", role: "ADMIN" }, query: check }, { orgMember: { leftAt: new Date() } });
    await free(organizationsRouter, "PATCH /:id/members/:userId", { params: person, body: { role: "OWNER" }, query: check }, { orgMember: { role: "MEMBER", leftAt: null } });
    expect(state.writes).toEqual([]);
  });

  it("the owner deleting their own agent or skill, changing their connector, or adding their agents to a shared key", async () => {
    const mine = { orgId: "org-1", ownerUserId: "admin-1" };
    await free(agentsRouter, "DELETE /:slug", { params: { slug: "helper" } }, { agentRepository: { id: "agent-1", slug: "helper", ...mine } });
    await free(skillsRouter, "DELETE /:slug", { params: { slug: "report" } }, { skillRepository: { id: "skill-1", slug: "report", ...mine } });
    await free(serversRouter, "POST /", { body: CONNECTOR }, { mcpServer: { id: "server-1", type: "acme", custom: { ...mine, updatedAt: new Date() } } });
    await free(settingsRouter, "POST /provider-credentials/:provider/share", { params: { provider: "codex" }, body: { agentIds: ["agent-2"] } }, { user: { orgId: "org-1" }, userProviderCredentials: { sharedCredentialId: "key-1" }, sharedProviderCredentialRepository: SHARED_KEY, agents: mine, agent: { id: "agent-2", slug: "two", ...mine } });
  });

  it("a key for an agent that isn't on a shared one, for one's own agent, or a new model for the shared key", async () => {
    const row = { provider: "codex", sharedCredentialId: null as string | null, baseUrl: null, authType: null };
    const bound = { ...row, sharedCredentialId: "key-1" };
    const save = (body: object = { key: {} }) => ({ params: { slug: "helper" }, body: { provider: "codex", ...body } });
    for (const [agent, key] of [[THEIRS, row], [{ ...THEIRS, ownerUserId: "admin-1" }, bound]] as const) {
      const rows = { agentRepository: agent, agentProviderCredentialsRepository: key };
      await free(agentsRouter, "POST /:slug/provider-credentials", save(), rows);
      await free(agentsRouter, "POST /:slug/provider-credentials/codex/oauth/start", save(), rows);
      await free(agentsRouter, "DELETE /:slug/provider-credentials/:provider", { params: { slug: "helper", provider: "codex" } }, rows);
    }
    await free(agentsRouter, "POST /:slug/provider-credentials", save({ model: "gpt-5" }), { agentRepository: THEIRS, agentProviderCredentialsRepository: bound });
  });

  it("the owner handing over their agent, approving a copy, deleting what they made", async () => {
    const own = { ...THEIRS, ownerUserId: "admin-1" };
    await free(agentsRouter, "POST /:slug/transfer-ownership", { params: { slug: "helper" }, body: { newOwnerUserId: "user-3" } }, { agentRepository: own });
    await free(agentsRouter, "POST /clone-requests/:requestId/approve", { params: { requestId: "req-1" } }, { agentRequestRepository: CLONE, agentRepository: own });
    await free(subagentsRouter, "DELETE /:name", { params: { name: "digger" } }, { subagentDefinitionRepository: { id: "sub-1", orgId: "org-1", createdByUserId: "admin-1" } });
    await free(loopCommandsRouter, "DELETE /:id", { params: { id: "loop-1" } }, { loopCommandDefinition: { id: "loop-1", name: "tidy", createdByUserId: "admin-1" } });
    await free(designSystemsRouter, "DELETE /:id", { params: { id: "ds-1" } }, { designSystemRepository: { id: "ds-1", name: "Brand", createdBy: "admin-1" } });
  });

  it("the owner or a contributor sharing an agent, anyone allowed taking a share away, and publishing one's own loop command", async () => {
    const share = { params: { slug: "helper", userId: "user-3" }, body: { userId: "user-3", role: "EDITOR" } };
    await free(agentsRouter, "POST /:slug/shares", share, { agentRepository: { ...THEIRS, ownerUserId: "admin-1" } });
    await free(agentsRouter, "DELETE /:slug/shares/:userId", share, { agentRepository: THEIRS });
    state.isAdmin = false;
    await free(agentsRouter, "POST /:slug/shares", share, { agentRepository: { ...THEIRS, scope: "global" } });
    for (const published of [true, false]) await free(loopCommandsRouter, "POST /:id/publish", { params: { id: "loop-1" }, body: { published } }, { loopCommandDefinition: { ...LOOP, createdByUserId: "admin-1" } });
  });

  it("editing one's own skill that everyone uses, or another person's that only they use", async () => {
    for (const skill of [{ ...GLOBAL_SKILL, ownerUserId: "admin-1" }, { ...GLOBAL_SKILL, scope: "personal" }]) {
      await free(skillsRouter, "PUT /:slug", { params: { slug: "report" }, body: { enabled: false } }, { skillRepository: skill });
      await free(skillsRouter, "PUT /:slug/files", { params: { slug: "report" }, body: { files: [] } }, { skillRepository: skill });
    }
  });

  it("the owner deleting their own connector, though they are an admin", async () => {
    await free(serversRouter, "DELETE /:id", { params: { id: "server-1" } }, { mcpServer: { id: "server-1", type: "acme", custom: { orgId: "org-1", ownerUserId: "admin-1" } } });
  });

  it("updating a personal skill, and rejecting an update of any", async () => {
    const sent = { params: { requestId: "req-1" }, body: { deviceSignature: "sig" } };
    const skill = { id: "skill-1", orgId: "org-1", slug: "report" };
    await free(skillsRouter, "POST /skill-update-requests/:requestId/approve", sent, { agentRequestRepository: PROPOSED, skillRepository: { ...skill, scope: "personal" } });
    await free(skillsRouter, "POST /skill-update-requests/:requestId/reject", sent, { agentRequestRepository: PROPOSED, skillRepository: { ...skill, scope: "global" } });
  });
});
