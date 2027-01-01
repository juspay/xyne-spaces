/**
 * The route contract's check (acl/route-guards.ts, run in the image build by
 * scripts/check-route-guards.ts): every route claw-auth mounts has a guard(), the unguarded list
 * holds only unguarded routes, and the ESLint rule's exemptions are unmounted routers that still
 * need it.
 */
import express from "express";
import { beforeAll, describe, expect, it } from "vitest";
import { adminRoutes } from "./admin-routes.testkit.js";
import { guard } from "./guard.js";
import { checkRouteGuards, stackOf, walk } from "./route-guards.js";

describe("every mounted route declares its access policy", () => {
  it("finds the mounted routes, every one guarded or listed, and only live exemptions", async () => {
    const { routes, problems } = await checkRouteGuards();
    expect(routes.map((r) => `${r.method} ${r.path}`)).toContain("POST /claw/api/v1/surfaces/slack/events");
    expect(problems).toEqual([]);
    const paths = routes.map((r) => r.path);
    for (const gone of ["/claw/api/v1/flow/action", "/claw/api/v1/internal/app-connectors/call", "/claw/api/v1/internal/workflow-sandbox/run"]) expect(paths).not.toContain(gone);
    expect(paths).toContain("/claw/api/v1/flow/app/:appId/action");
  }, 120_000);
});

/** The lookups that tell whether someone is an org admin or an agent admin. */
const ROLES = ["orgAdmins", "isOrgOwner", "isOrgAdmin", "isAgentAdmin"].map((name) => `middleware/agent-acl.ts#${name}`);
/** Where the role only shows more, or says what a person's own run or chat may use. */
const ONLY_SEES = [
  "acl/policies/agent.ts#seen",
  "acl/policies/agent-list.ts#visibleWhere",
  "lib/start-run.ts#prepareRun",
  "routes/agent-chat.ts#conversationAgent",
  "routes/artifact-app-agents.ts#listReachableAgents",
];

/**
 * The routes an admin's role opens that ask for no passkey, by why. A new one asks (requireAdminPasskey) or is added here.
 * A route counts as asking when any of its branches does: which ones do is tested in routes/admin-passkey.routes.test.ts.
 * A role is found by the names above: look one up through them, not in the database or at the data plane directly.
 */
const ASKS_NOTHING: Record<string, string[]> = {
  "says no, takes something away or only stops something": [
    "routes/agents.ts POST /requests/:requestId/reject",
    "routes/agents.ts POST /clone-requests/:requestId/reject",
    "routes/agents.ts DELETE /:slug/shares/:userId",
    "routes/agents.ts POST /:slug/delegation-requests/:grantId/revoke",
    "routes/agents.ts DELETE /:slug/delegation-grants/:grantId",
    "routes/agents.ts POST /:slug/monitor/close-lost",
    "routes/scheduled-jobs.ts POST /:id/pause",
    "routes/scheduled-jobs.ts POST /:id/cancel",
    "routes/scheduled-jobs.ts DELETE /:id",
    "routes/servers.ts POST /publish-requests/:id/reject",
    "routes/skills.ts POST /skill-update-requests/:requestId/reject",
    "routes/subagents.ts DELETE /:name/shares/:userId",
    // The /experiment command: its admin shows or stops another person's.
    "routes/approval-retry.ts POST /",
    "routes/webhook.ts POST /app/:appId",
  ],
  "asks for the passkey another way: copying a key has an approval of its own (lib/model-credential-flows.ts copyToShared)": [
    "routes/admin.ts POST /provider-credentials/promote",
    "routes/admin.ts POST /provider-credentials/:id/adopt",
  ],
  "a copy of one's own: an admin may read the agents of their org": [
    "routes/agents.ts POST /:slug/clone",
  ],
  "asked for at its start: this finishes connecting an account": [
    "routes/agents.ts POST /:slug/provider-credentials/codex/oauth/exchange",
    "routes/agents.ts POST /:slug/provider-credentials/claude/oauth/exchange",
    "routes/agents.ts POST /:slug/provider-credentials/copilot/github-poll",
  ],
  "adds an agent to a Spaces workspace: Spaces lets only its workspace admins": [
    "routes/agents.ts POST /:slug/register-in-spaces",
  ],
  "an org admin's change of a sandbox profile, made in Spaces: the passkey needs a Claw browser session": [
    "routes/sandbox-profiles-internal.ts PUT /:key",
    "routes/sandbox-profiles-internal.ts POST /:key/enabled",
    "routes/sandbox-profiles-internal.ts POST /:key/reset",
  ],
  "the owner's to do; the role alone does nothing, or only for an agent without an owner": [
    "routes/agents.ts POST /:slug/delegation-requests/:grantId/decision",
    "routes/scheduled-jobs.ts POST /:id/resume",
    "routes/scheduled-jobs.ts POST /:id/update",
  ],
  "the role only shows more, or says which agents one's own run may call": [
    "routes/agent-chat.ts POST /:slug/chat",
    "routes/agent-chat.ts POST /:slug/chat/:convId/open",
    "routes/run-stream.ts POST /",
    "routes/skills.ts POST /:slug/propose-update",
  ],
  "a running agent's call or a service's, not a browser's: there is nobody to ask here": [
    "routes/mcp.ts POST /:sessionId/mcp/call",
    "routes/memory.ts POST /agent-file",
    "routes/memory.ts POST /twin-memory",
    "routes/run.ts POST /delegated-run/start",
    "routes/scheduled-jobs.ts POST /:id/reschedule",
  ],
  "upkeep: checks, lists or works out again what is there": [
    "routes/admin-backfill-design-systems.ts POST /backfill-design-systems",
    "routes/agent-index.ts POST /agents/:slug/sync",
    "routes/agent-index.ts POST /rebuild",
    "routes/agent-index.ts POST /usage-patterns/sync-all",
    "routes/agent-index.ts POST /agents/:slug/usage-patterns",
    "routes/agents.ts POST /:slug/provider-credentials/litellm/models",
    "routes/agents.ts POST /:slug/provider-credentials/:provider/verify",
    "routes/connections.ts POST /:userId/connections/:id/tools",
    "routes/subagents.ts POST /fast/drift/check",
    "routes/subagents.ts POST /checks/eval-all",
    "routes/subagents.ts POST /:name/checks/eval",
  ],
  "a verdict or a test of answers, which changes no agent": [
    "routes/subagents.ts POST /fast/reviews/:id",
    "routes/search-evals/sheets.ts POST /sheets",
    "routes/search-evals/runs.ts POST /sheets/:id/runs",
  ],
  "making or editing an agent, subagent, loop command or design system doesn't ask; giving it to someone, publishing, handing over and deleting it do": [
    // An agent's proposed change, applied from its card (lib/agent-tools-apply.ts).
    "routes/agent-chat.ts POST /:slug/chat/approve-action",
    "routes/flow-action.ts POST /:appId/action",
    "routes/agent-index.ts PUT /agents/:slug/usage-patterns",
    "routes/agents.ts POST /",
    "routes/agents.ts PUT /:slug",
    "routes/agents.ts PATCH /:slug/design-system",
    "routes/agents.ts POST /:slug/prompt-versions/:version/activate",
    "routes/agents.ts POST /:slug/delegation-grants",
    "routes/agents.ts POST /:slug/fork-subagent",
    "routes/agents.ts POST /:slug/tools",
    "routes/agents.ts DELETE /:slug/tools/:toolId",
    "routes/agents.ts POST /:slug/skills",
    "routes/agents.ts DELETE /:slug/skills/:skillId",
    "routes/agents.ts POST /:slug/upload-picture",
    "routes/agents.ts POST /:slug/proactivity/card",
    "routes/agents.ts POST /:slug/mcp/connections",
    "routes/agents.ts DELETE /:slug/mcp/connections/:mcpServerType/:instanceSlug",
    "routes/agents.ts POST /:slug/mcp/connections/:mcpServerType/:instanceSlug/tools",
    "routes/design-systems.ts PATCH /:id",
    "routes/loop-commands.ts PUT /:id",
    "routes/loop-commands.ts POST /:id/rollback",
    "routes/subagents.ts PUT /:name",
    "routes/subagents.ts POST /:name/enable",
    "routes/subagents.ts POST /:name/mcp/connections",
    "routes/subagents.ts DELETE /:name/mcp/connections/:mcpServerType/:instanceSlug",
    "routes/texts.ts POST /intake",
  ],
  "agent memory is off (routes/memory.ts twinMemoryOnly)": [
    "routes/memory.ts POST /reviews/reject-all",
    "routes/memory.ts POST /batches/:id/reject",
    "routes/memory.ts POST /banks/:agentSlug/retention-sweep",
    "routes/memory.ts POST /banks/:agentSlug/consolidate",
    "routes/memory.ts PATCH /review/:id",
    "routes/memory.ts POST /reviews/approve-all",
    "routes/memory.ts POST /batches/:id/approve",
    "routes/memory.ts DELETE /banks/:agentSlug/memories/:hindsightMemoryId",
    "routes/memory.ts POST /banks/:agentSlug/memories/import",
    "routes/memory.ts POST /banks/:agentSlug/upload-md",
    "routes/memory.ts POST /banks/:agentSlug/upload-session",
    "routes/memory.ts POST /banks/:agentSlug/backfill",
    "routes/memory.ts POST /banks/:agentSlug/enable",
    "routes/memory.ts POST /banks/:agentSlug/disable",
    "routes/memory.ts POST /banks/:agentSlug/clear-all",
    "routes/memory.ts DELETE /banks/:agentSlug/subsystems/:subsystem",
  ],
  "Slack is off": [
    "surfaces/slack/routes/apps.ts POST /config-token",
    "surfaces/slack/routes/apps.ts POST /agents/:slug/sync-app",
    "surfaces/slack/routes/apps.ts POST /agents/:slug/create-app",
    "surfaces/slack/routes/apps.ts DELETE /agents/:slug/slack-app",
    "surfaces/slack/routes/apps.ts POST /agents/:slug/register-command",
  ],
};

/** The routes that ask for an admin's passkey and write no audit row, by why. A new one writes a row (lib/audit.ts) or is added here. */
const WRITES_NO_ROW: Record<string, string[]> = {
  "starts a sign-in: the row comes when the login is saved": [
    "routes/agents.ts POST /:slug/provider-credentials/codex/oauth/start",
    "routes/agents.ts POST /:slug/provider-credentials/claude/oauth/start",
    "routes/agents.ts POST /:slug/provider-credentials/copilot/github-login",
  ],
  "writes none": [
    "routes/daily-brief.ts PUT /settings",
    "routes/local-harness.ts PUT /workspace-settings",
    "routes/loop-commands.ts POST /:id/publish",
    "routes/loop-commands.ts DELETE /:id",
    "routes/skills.ts PUT /:slug",
    "routes/skills.ts PUT /:slug/files",
  ],
};

type Stack = ReturnType<typeof stackOf>;
/** The mounted routes that aren't reads, each once however often its router is mounted: verb and the path its router was given. */
function registered(stack: Stack, out = new Map<unknown, [verb: string, path: string][]>()): [verb: string, path: string][] {
  for (const { route, handle } of stack) {
    if (route) out.set(route, Object.keys(route.methods).filter((verb) => verb !== "get").flatMap((verb) => [route.path].flat().map((path) => [verb.toUpperCase(), String(path)] as [string, string])));
    else if (Array.isArray(handle.stack)) registered(handle.stack, out);
  }
  return [...out.values()].flat();
}

describe("every change an admin's role allows asks for their passkey", () => {
  let found: ReturnType<typeof adminRoutes>;
  beforeAll(() => {
    found = adminRoutes(ROLES, "lib/admin-passkey.ts#requireAdminPasskey", "lib/audit.ts#writeAuditLog", ONLY_SEES);
  });

  it("reads every mounted route from the source", async () => {
    const { mountRoutes } = await import("../http/routes.js");
    const app = express();
    mountRoutes(app);
    // Made once per connector (lib/mcp-oauth-provider.ts), each to start the caller's own sign-in.
    const mounted = registered(stackOf(app)).filter(([, path]) => !/^\/:userId\/oauth\/[^/:]+\/authorize$/.test(path));
    expect(mounted.length).toBeGreaterThan(250);
    const left = [...found];
    const missed = mounted.filter(([verb, path]) => {
      const at = left.findIndex((f) => f.path === path && (f.verb === verb || f.verb === "ALL"));
      if (at >= 0 && left[at]!.verb !== "ALL") left.splice(at, 1);
      return at < 0;
    });
    expect(missed).toEqual([]);
  }, 120_000);

  it("or is listed with the reason it doesn't", () => {
    const open = found.filter((f) => f.byRole && !f.asks);
    const listed = Object.values(ASKS_NOTHING).flat();
    expect(open.filter((f) => !listed.includes(f.route)).map((f) => `${f.route} (${f.byRole!.join(" > ")})`)).toEqual([]);
    expect(listed.filter((route) => !open.some((f) => f.route === route)), "listed, but it asks or isn't an admin's").toEqual([]);
    expect(found.filter((f) => f.asks && !f.byRole).map((f) => f.route), "asks, but no role was found: the reader misses it").toEqual([]);
    expect(found.filter((f) => f.asks).length).toBeGreaterThan(40);
  });

  it("and writes an audit row, or is listed with the reason it doesn't", () => {
    const without = found.filter((f) => f.asks && !f.audits).map((f) => f.route);
    expect(without.sort()).toEqual(Object.values(WRITES_NO_ROW).flat().sort());
  });
});

describe("the walk", () => {
  it("follows mounted routers under their paths and tells guarded routes from the rest", () => {
    const app = express();
    const inner = express.Router();
    inner.get("/x/:id", guard({ who: ["user"] }), (_req, res) => res.end());
    inner.post("/y", (_req, res) => res.end());
    app.use("/api", (_req, _res, next) => next(), inner);
    app.put("/z", guard({ who: ["public"] }), (_req, res) => res.end());
    const { routes, routers } = walk(stackOf(app));
    expect(routes).toEqual([
      { method: "GET", path: "/api/x/:id", guarded: true },
      { method: "POST", path: "/api/y", guarded: false },
      { method: "PUT", path: "/z", guarded: true },
    ]);
    expect(routers.has(inner)).toBe(true);
  });
});
