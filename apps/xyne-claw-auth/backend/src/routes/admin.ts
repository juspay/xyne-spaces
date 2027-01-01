import { Router, type Request, type Response } from "express";
import { parseIntParam } from "../lib/metrics-core.js";
import { connectorBox, connectorIntake, sealTypedConnector } from "../lib/connector-credentials.js";
import { resolveConnectorDefinition } from "../mcp/connector-definitions.js";
import { agentCredentialScope } from "../lib/provider-credential-scope.js";
import { copyToShared } from "../lib/model-credential-flows.js";
import { errMsg } from "../lib/errors.js";
import { asyncHandler, ok, badRequest, forbidden, notFound, conflict, errorMiddleware, refusalStatus } from "../lib/http.js";
import { requireAgentAdmin, getRequesterId, getOrgId, isOrgAdmin, isRequestOrgAdmin, isRequestAgentAdmin, hasSearchEvalAccess, requireRequester, orgAdmins } from "../middleware/agent-acl.js";
import { windowFromDays } from "../lib/time-window.js";
import { writeAuditLog } from "../lib/audit.js";
import { requireAdminPasskey } from "../lib/admin-passkey.js";
import { orgLlmEndpointPolicy, pendingLlmEndpoints, setOrgCustomLlmEndpoints } from "../lib/llm-endpoints.js";
import { userRoleRepository, userRepository, auditLogRepository, agentRunRepository, agentRepository, sharedProviderCredentialRepository, agentProviderCredentialsRepository } from "../repositories/index.js";
import { prisma } from "../db.js";
import { findUserByAnyId } from "../lib/users-jit.js";
import { evictSession, evictSessions } from "../mcp/runner.js";
import { broadcastMcpRestart } from "../lib/mcp-restart-signal.js";
import { getAdminOrgScope, getOrgNameMap, withOrgLabel } from "../lib/admin-org-scope.js";
import { connectorAccessSelect, isBuiltInConnector, isUsableInOrg, isVisibleInOrg } from "../lib/connector-visibility.js";
import { orgCredentialsFallBack } from "../lib/connector-availability.js";

import { guard, type GuardSpec } from "../acl/guard.js";
import { addGrant, isPersonInOrg, principalOf } from "../acl/principal.js";
// The run views below are an agent admin's: orgView checks that and opens the org's runs.
import { orgView } from "../acl/policies/agent-run.js";
import * as org from "../acl/policies/org.js";
import * as userAcl from "../acl/policies/user.js";
import * as connector from "../acl/policies/connector.js";
import * as credential from "../acl/policies/provider-credential.js";
import { orgAgent } from "../acl/policies/agent.js";
import { createLogger } from "../logger.js";
import { SPACES_SERVERS } from "../lib/spaces-session-server-types.js";
const log = createLogger("admin");

const router = Router();

// Roles grantable through this endpoint, by an org admin, to people in their own org only:
// SEARCH_EVAL_ACCESS, a narrower grant for the Search Evals feature (middleware/agent-acl.ts
// hasSearchEvalAccess). Admins aren't a role here: they are the data plane's per-org list, changed
// on the Organization page with an admin's passkey (agent-acl.ts orgAdmins).
const GRANTABLE_ROLES = ["SEARCH_EVAL_ACCESS"] as const;
type GrantableRole = (typeof GRANTABLE_ROLES)[number];

function parseRole(raw: unknown): GrantableRole | null {
  const r = typeof raw === "string" && raw.trim() ? raw.trim() : "SEARCH_EVAL_ACCESS";
  return (GRANTABLE_ROLES as readonly string[]).includes(r) ? (r as GrantableRole) : null;
}

/** Admins are the data plane's per-org list, changed on the Organization page with a passkey. */
const ADMINS_ELSEWHERE = "Admins are managed on the Organization page, with your passkey.";

router.get("/roles", guard({ who: ["user"], check: org.admin }), asyncHandler(async (req: Request, res: Response) => {
  // ?role=CLAW_ADMIN (the frontend's name for it) lists the org's admins: the data plane's list for
  // the requester's org, in the shape role rows used to have.
  if (req.query["role"] === "CLAW_ADMIN") {
    const orgId = getOrgId(req);
    const ids = orgId ? [...(await orgAdmins(orgId, getRequesterId(req)!))] : [];
    const users = await prisma.user.findMany({ where: { id: { in: ids }, orgId: orgId ?? "" }, select: { id: true, name: true, email: true, orgId: true } });
    ok(res, users.map((u) => ({ id: `org-admin:${u.id}`, userId: u.id, role: "CLAW_ADMIN", grantedBy: null, createdAt: new Date(0).toISOString(), user: u })));
    return;
  }
  const role = parseRole(req.query["role"]);
  if (!role) throw badRequest(`role must be one of: ${GRANTABLE_ROLES.join(", ")}`);
  // Only the requester's own org's grants.
  const orgId = getOrgId(req);
  const roles = orgId ? await userRoleRepository.listByRole(role, orgId) : [];
  const orgNames = await getOrgNameMap(roles.map((r) => r.user.orgId));
  ok(res, roles.map((r) => ({
    ...r,
    user: withOrgLabel(r.user, orgNames),
  })));
}));

router.post("/roles", guard({ who: ["user"], check: org.admin }), asyncHandler(async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req)!;
  // Accept the field as `userId` (legacy) or `userIdOrEmail` (frontend
  // started passing emails too). Either is looked up first by ID then by
  // email — matches the pattern used by /subagents/:name/shares.
  const body = req.body as { userId?: string; userIdOrEmail?: string; role?: string };
  const raw = (body.userIdOrEmail ?? body.userId ?? "").trim();
  if (!raw) throw badRequest("userId or email is required");
  const role = parseRole(body.role);
  if (!role) throw badRequest(body.role === undefined || body.role === "CLAW_ADMIN" ? ADMINS_ELSEWHERE : `role must be one of: ${GRANTABLE_ROLES.join(", ")}`);

  // `raw` may be a canonical Claw id, a Spaces workspace-scoped alias, or an
  // email — resolve through all three ladders before giving up.
  let targetUser = await findUserByAnyId(raw);
  const requesterOrgId = getOrgId(req);
  if (!targetUser && requesterOrgId) {
    targetUser = await prisma.user.findFirst({ where: { email: raw, orgId: requesterOrgId } });
  }
  if (!targetUser) throw notFound(`No user matches "${raw}"`);
  // Only to someone in the requester's own org.
  if (!requesterOrgId || targetUser.orgId !== requesterOrgId) throw notFound(`No user matches "${raw}"`);

  await requireAdminPasskey(req, "role-grant", `${raw} ${role}`);
  const grantedRole = await userRoleRepository.upsert(targetUser.id, role, requesterId);
  await writeAuditLog({
    actorUserId: requesterId,
    eventType: "ROLE_GRANTED",
    targetId: targetUser.id,
    description: `${role} granted to ${targetUser.email}`,
    metadata: { targetEmail: targetUser.email, role },
  });
  log.info(`[admin] ${role} granted to user=${targetUser.id} by ${requesterId}`);
  res.status(201).json({ success: true, data: grantedRole });
}));

router.delete("/roles/:userId", guard({ who: ["user"], params: { userId: userAcl.sameOrg }, check: org.admin }), async (req: Request<{ userId: string }>, res: Response) => {
  try {
    const requesterId = getRequesterId(req)!;
    const { userId } = req.params;
    const role = parseRole(req.query["role"]);
    if (!role || req.query["role"] === undefined) {
      res.status(400).json({ success: false, error: req.query["role"] === undefined || req.query["role"] === "CLAW_ADMIN" ? ADMINS_ELSEWHERE : `role must be one of: ${GRANTABLE_ROLES.join(", ")}` });
      return;
    }
    if (userId === requesterId) { res.status(400).json({ success: false, error: `Cannot revoke your own ${role} role` }); return; }

    // Accept either a canonical Claw id or a Spaces alias for the target.
    const targetUser = await findUserByAnyId(userId);
    if (!targetUser || targetUser.orgId !== getOrgId(req)) { res.status(404).json({ success: false, error: "User not found" }); return; }
    if (targetUser.id === requesterId) { res.status(400).json({ success: false, error: `Cannot revoke your own ${role} role` }); return; }

    await requireAdminPasskey(req, "role-revoke", `${userId} ${role}`);
    await userRoleRepository.delete(targetUser.id, role);
    await writeAuditLog({ actorUserId: requesterId, eventType: "ROLE_REVOKED", targetId: targetUser.id, description: `${role} revoked from ${targetUser.email}`, metadata: { targetEmail: targetUser.email, role } });
    log.info(`[admin] ${role} revoked from user=${targetUser.id} by ${requesterId}`);
    res.json({ success: true });
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && (err as { code: string }).code === "P2025") {
      res.status(404).json({ success: false, error: "User does not have that role" });
      return;
    }
    if (refusalStatus(err)) return errorMiddleware(err, req, res, () => {});
    log.error("[admin] revoke role error:", err);
    res.status(500).json({ success: false, error: "Internal server error" });
  }
});

// Self-check only. The `:userId` path param is preserved for backward
// compatibility with the existing frontend helper (checkIsAdmin) but is
// IGNORED — the admin lookup is always run against the authenticated
// caller resolved by requireAuth. This prevents a non-admin from probing
// arbitrary userIds to discover who in the org is an admin. Answers for the requester's own org.
router.get("/roles/check/:userId", guard({ who: ["user"] }), asyncHandler(async (req: Request<{ userId: string }>, res: Response) => {
  const requesterId = requireRequester(req, "Unauthenticated");
  const [admin, agentAdmin, searchEvalAccess] = await Promise.all([
    isRequestOrgAdmin(req),
    isRequestAgentAdmin(req),
    hasSearchEvalAccess(requesterId, getOrgId(req)),
  ]);
  // `isAgentAdmin` opens the admin pages; `isOrgAdmin` the trust parts of them (connector reviews,
  // org credentials, admins).
  ok(res, { isAgentAdmin: agentAdmin, isOrgAdmin: admin, hasSearchEvalAccess: searchEvalAccess });
}));

router.get("/audit-logs", guard({ who: ["user"], check: org.agentAdmin }), asyncHandler(async (req: Request, res: Response) => {
  const limit = parseIntParam(req.query["limit"], 50, 1, 200);
  const offset = parseIntParam(req.query["offset"], 0, 0);
  const eventType = req.query["eventType"] as string | undefined;
  const targetId = req.query["targetId"] as string | undefined;
  const startRaw = req.query["startDate"] as string | undefined;
  const endRaw = req.query["endDate"] as string | undefined;
  const startDate = startRaw ? new Date(startRaw) : undefined;
  const endDate = endRaw ? new Date(endRaw) : undefined;
  const validStart = startDate && !Number.isNaN(startDate.getTime()) ? startDate : undefined;
  const validEnd = endDate && !Number.isNaN(endDate.getTime()) ? endDate : undefined;
  // The org's own entries (acl/models/catalog.ts).
  const [logs, total] = await Promise.all([
    auditLogRepository.list({ eventType, targetId, startDate: validStart, endDate: validEnd, limit, offset }),
    auditLogRepository.count({ eventType, targetId, startDate: validStart, endDate: validEnd }),
  ]);
  ok(res, logs, { total, limit, offset });
}));

// ── LLM endpoints (custom provider base URLs) awaiting an org admin ──────
// A credential whose base URL is not the provider's own runs only once its origin is approved in
// the credential's org (lib/llm-endpoints.ts). Each org's admins see and review their org's only.

/** The requester's org, when they are an admin of it. */
async function requireOrgAdminOrg(req: Request): Promise<{ userId: string; orgId: string }> {
  const userId = requireRequester(req);
  const orgId = getOrgId(req);
  if (!orgId || !(await isOrgAdmin(userId, orgId))) throw forbidden("Org admin access required");
  return { userId, orgId };
}

// The custom origins the org's saved credentials point at, not approved yet. Approving and removing
// is the admin's passkey at the data plane (routes/devices.ts llm-endpoints-change).
router.get("/llm-endpoints", guard({ who: ["user"], check: org.admin }), asyncHandler(async (req: Request, res: Response) => {
  const { orgId } = await requireOrgAdminOrg(req);
  // An org admin (requireOrgAdminOrg) sees where all of the org's keys point, not only their own.
  addGrant("UserProviderCredentials", { user: { orgId } }, { read: true });
  ok(res, { pending: await pendingLlmEndpoints(orgId) });
}));

// The org's policy: the deployment's ceiling (CLAW_CUSTOM_LLM_ENDPOINTS, CLAW_ALLOWED_LLM_PROVIDERS)
// and the org's own switch, which can only tighten it.
router.get("/llm-endpoints/policy", guard({ who: ["user"], check: org.admin }), asyncHandler(async (req: Request, res: Response) => {
  const { orgId } = await requireOrgAdminOrg(req);
  ok(res, await orgLlmEndpointPolicy(orgId));
}));

router.put("/llm-endpoints/policy", guard({ who: ["user"], check: org.admin }), asyncHandler(async (req: Request, res: Response) => {
  const { userId, orgId } = await requireOrgAdminOrg(req);
  const { customEndpoints } = (req.body ?? {}) as { customEndpoints?: unknown };
  if (typeof customEndpoints !== "boolean") throw badRequest("customEndpoints must be a boolean");
  await requireAdminPasskey(req, "custom-llm-endpoints", customEndpoints ? "on" : "off");
  ok(res, await setOrgCustomLlmEndpoints(orgId, customEndpoints, userId));
}));

// Everything below this line is agent-admin-only (org admins are agent admins too); the
// trust routes below (org connector credentials, revoke) add their own `requireOrgAdmin`.
//
// Guarding each route individually meant a route added without the guard was
// served to any authenticated caller. Default-deny here
// makes the guard the property of the router rather than something each new
// route has to remember.
//
// This sits AFTER `/roles/check/:userId` deliberately. That route answers "is
// the caller an admin" for the frontend and must stay reachable by non-admins;
// it already resolves the requester itself and ignores the path parameter.
// Routes registered above keep their explicit guard, so this ordering isn't
// load-bearing for them.
router.use(requireAgentAdmin);


// ── Ratings aggregation ──────────────────────────────────────────────

function cutoffFromDays(daysParam: unknown): Date | null {
  if (daysParam === "all") return null;
  const days = typeof daysParam === "string" ? parseInt(daysParam, 10) : NaN;
  if (!Number.isFinite(days) || days <= 0) return null;
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d;
}

router.get("/ratings/stats", guard({ who: ["user"], check: orgView }), asyncHandler(async (req: Request, res: Response) => {
  const scope = getAdminOrgScope(req, "/admin/ratings/stats");
  const cutoff = cutoffFromDays(req.query["days"] ?? "30");
  const stats = await agentRunRepository.ratingStatsByAgent(cutoff, scope.orgId);
  ok(res, stats);
}));

// ── Usage aggregation (per-agent token + run counts) ─────────────────

router.get("/usage/stats", guard({ who: ["user"], check: orgView }), asyncHandler(async (req: Request, res: Response) => {
  const scope = getAdminOrgScope(req, "/admin/usage/stats");
  const cutoff = cutoffFromDays(req.query["days"] ?? "30");
  const rows = await prisma.agentRun.groupBy({
    by: scope.allOrgs ? ["orgId", "agentSlug"] : ["agentSlug"],
    where: {
      ...(cutoff ? { startedAt: { gte: cutoff } } : {}),
      ...(scope.orgId ? { orgId: scope.orgId } : {}),
    },
    _count: { _all: true },
    _sum: {
      tokensIn: true,
      tokensOut: true,
      tokensCacheRead: true,
      tokensCacheWrite: true,
    },
  });
  const orgNames = scope.allOrgs ? await getOrgNameMap(rows.map((r) => "orgId" in r ? r.orgId : null)) : new Map();
  const stats = rows
    .map((r) => ({
      agentSlug: r.agentSlug,
      ...("orgId" in r ? withOrgLabel({ orgId: r.orgId }, orgNames) : {}),
      runs: r._count._all,
      tokensIn: r._sum.tokensIn ?? 0,
      tokensOut: r._sum.tokensOut ?? 0,
      tokensCacheRead: r._sum.tokensCacheRead ?? 0,
      tokensCacheWrite: r._sum.tokensCacheWrite ?? 0,
    }))
    .sort((a, b) => (b.tokensIn + b.tokensOut) - (a.tokensIn + a.tokensOut));
  ok(res, stats);
}));

// ── Scheduled jobs (admin-wide view) ─────────────────────────────────

router.get("/scheduled-jobs", guard({ who: ["user"], check: org.agentAdmin }), asyncHandler(async (req: Request, res: Response) => {
  const scope = getAdminOrgScope(req, "/admin/scheduled-jobs");
  const { status, agentSlug, userId } = req.query as {
    status?: string;
    agentSlug?: string;
    userId?: string;
  };
  const limit = parseIntParam(req.query["limit"], 50, 1, 200);
  const offset = parseIntParam(req.query["offset"], 0, 0);

  // The admin's org-wide view (the guard checked they're an agent admin): their own org's jobs.
  const p = principalOf(req);
  if (!isPersonInOrg(p)) throw notFound("Not found");
  addGrant("ScheduledJob", { orgId: p.orgId }, { read: true });

  const where: Record<string, unknown> = { orgId: p.orgId };
  if (status) where["status"] = status;
  if (agentSlug) where["agentSlug"] = agentSlug;
  if (userId) where["userId"] = userId;

  const [rows, total] = await Promise.all([
    prisma.scheduledJob.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      skip: offset,
    }),
    prisma.scheduledJob.count({ where }),
  ]);

  const userIds = Array.from(new Set(rows.map((r) => r.userId)));
  const users = await userRepository.findByIds(userIds);
  const userById = new Map(users.map((u) => [u.id, u]));
  const orgNames = scope.allOrgs ? await getOrgNameMap(rows.map((r) => r.orgId)) : new Map();

  ok(res, {
    rows: rows.map((r) => ({
      ...r,
      ...(scope.allOrgs ? withOrgLabel({ orgId: r.orgId }, orgNames) : {}),
      delayMs: r.delayMs != null ? Number(r.delayMs) : null,
      user: userById.get(r.userId) ?? null,
    })),
    total,
  });
}));

// ── Global MCP credentials (admin-only fallback creds) ──────────────────────

/** The org an admin acts in: their session's, never one the request names (admins are per org). */
function sessionOrg(req: Request): string {
  const orgId = getOrgId(req);
  if (!orgId) throw badRequest("No org context");
  return orgId;
}

/**
 * The connector an org admin sets their org's credentials for: usable in their org (another org's
 * custom connector is not found), and not one that uses each person's own login.
 */
async function orgCredentialServer(type: string, orgId: string): Promise<{ id: string; type: string; name: string }> {
  const server = await prisma.mcpServer.findUnique({ where: { type }, select: { id: true, name: true, isOauth: true, ...connectorAccessSelect } });
  if (!server || !isVisibleInOrg(server, orgId)) throw notFound("MCP server not found");
  if (!isUsableInOrg(server, orgId)) throw badRequest("This connector isn't usable in your org");
  if (!orgCredentialsFallBack(server.type, server.isOauth)) throw badRequest("this connector uses each person's own login");
  return server;
}

// Disabled: not org-scoped (restarts MCP processes on every pod, shared by every org). Re-enable per org or for platform operators.
// router.post("/mcp-servers/restart", guard({ who: ["user"], check: org.admin }), asyncHandler(async (req: Request, res: Response) => {
//   const raw = (req.body as { serverType?: unknown } | undefined)?.serverType;
//   if (raw !== undefined && (typeof raw !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(raw))) {
//     throw badRequest("serverType must be a server type such as xyne-spaces");
//   }
//   const serverType = typeof raw === "string" ? raw : undefined;
//   const podsNotified = await broadcastMcpRestart(serverType);
//   log.info(`[admin] MCP restart (${serverType ?? "all servers"}) requested by ${getRequesterId(req)}; ${podsNotified} pod(s) notified`);
//   ok(res, { serverType: serverType ?? null, podsNotified });
// }));

router.get("/mcp-servers", guard({ who: ["user"], check: org.admin }), asyncHandler(async (req: Request, res: Response) => {
  // The connector registry, with the session org's credential row only (admins are per org).
  const orgId = sessionOrg(req);
  const servers = await prisma.mcpServer.findMany({
    include: { globalCredentials: { where: { orgId } }, custom: { select: { orgId: true, status: true } } },
    orderBy: { name: "asc" },
  });
  ok(res, servers.filter((s) => isVisibleInOrg(s, orgId) && !SPACES_SERVERS.has(s.type)).map((s) => {
    const orgCreds = s.globalCredentials[0] ?? null;
    return {
      id: s.id,
      type: s.type,
      name: s.name,
      description: s.description,
      enabled: s.enabled,
      // The org's own row is its opt-in to fall back to it (lib/connector-availability.ts).
      allowGlobalFallback: Boolean(orgCreds) && orgCredentialsFallBack(s.type, s.isOauth),
      hasGlobalCredentials: Boolean(orgCreds),
      globalCredentialsUpdatedAt: orgCreds?.updatedAt ?? null,
      globalCredentialsSetByUserId: orgCreds?.setByUserId ?? null,
      orgGlobalCredentials: s.globalCredentials.map((c) => ({ orgId: c.orgId, updatedAt: c.updatedAt, setByUserId: c.setByUserId })),
    };
  }));
}));

// Disabled: not org-scoped (one McpServer.allowGlobalFallback switch, shared by every org). Re-enable per org or for platform operators.
// router.put("/mcp-servers/:type/global-fallback", guard({ who: ["user"], check: org.admin }), asyncHandler(async (req: Request<{ type: string }>, res: Response) => {
//   const requesterId = getRequesterId(req)!;
//   const { allow } = req.body as { allow?: boolean };
//   if (typeof allow !== "boolean") throw badRequest("allow (boolean) is required");
//   const server = await prisma.mcpServer.findUnique({ where: { type: req.params.type } });
//   if (!server) throw notFound("MCP server not found");
//
//   await prisma.mcpServer.update({ where: { id: server.id }, data: { allowGlobalFallback: allow } });
//   await writeAuditLog({
//     actorUserId: requesterId,
//     eventType: allow ? "MCP_GLOBAL_FALLBACK_ENABLED" : "MCP_GLOBAL_FALLBACK_DISABLED",
//     targetId: server.id,
//     description: `Global fallback ${allow ? "enabled" : "disabled"} for MCP server ${server.type}`,
//   });
//   ok(res, { type: server.type, allowGlobalFallback: allow });
// }));

// Kill switch: a switched-off connector resolves no credentials, so no run can call it
// (lib/credentials-loader.ts). Switching off also restarts its live MCP processes. Either way
// needs the admin's passkey for this connector (lib/admin-passkey.ts).
// Disabled: not org-scoped (one McpServer.enabled kill switch, shared by every org). Re-enable per org or for platform operators.
// router.put("/mcp-servers/:type/enabled", guard({ who: ["user"], check: org.admin }), asyncHandler(async (req: Request<{ type: string }>, res: Response) => {
//   const requesterId = getRequesterId(req)!;
//   const { enabled } = req.body as { enabled?: boolean };
//   if (typeof enabled !== "boolean") throw badRequest("enabled (boolean) is required");
//   const server = await prisma.mcpServer.findUnique({ where: { type: req.params.type } });
//   if (!server) throw notFound("MCP server not found");
//   await requireAdminPasskey(req, enabled ? "mcp-connector-on" : "mcp-connector-off", server.type);
//
//   await prisma.mcpServer.update({ where: { id: server.id }, data: { enabled } });
//   const podsNotified = enabled ? 0 : await broadcastMcpRestart(server.type);
//   await writeAuditLog({
//     actorUserId: requesterId,
//     eventType: enabled ? "MCP_CONNECTOR_SWITCHED_ON" : "MCP_CONNECTOR_SWITCHED_OFF",
//     targetId: server.id,
//     description: `MCP server ${server.type} switched ${enabled ? "on" : "off"}`,
//   });
//   ok(res, { type: server.type, enabled, podsNotified });
// }));

// Deletes the session org's stored credentials for a connector (its people's, agents',
// subagents' and global rows), so they all need to reconnect. Needs the admin's passkey for
// this connector.
router.post("/mcp-servers/:type/revoke-credentials", guard({ who: ["user"], params: { type: connector.visible }, check: org.admin }), asyncHandler(async (req: Request<{ type: string }>, res: Response) => {
  const requesterId = getRequesterId(req)!;
  const orgId = sessionOrg(req);
  const server = await prisma.mcpServer.findUnique({ where: { type: req.params.type } });
  if (!server) throw notFound("MCP server not found");
  await requireAdminPasskey(req, "mcp-connector-revoke", server.type);

  const mcpServerId = server.id;
  // org.admin checked them, and their passkey: the org's people's connections to it, not only their own.
  addGrant("UserMcpConnection", { mcpServerId, user: { orgId } });
  const [pins, users, agents, subagents, globals] = await prisma.$transaction([
    prisma.agentMcpConnection.findMany({ where: { mcpServerId, agent: { orgId } }, select: { agentId: true, slug: true } }),
    prisma.userMcpConnection.deleteMany({ where: { mcpServerId, user: { orgId } } }),
    prisma.agentMcpConnection.deleteMany({ where: { mcpServerId, agent: { orgId } } }),
    prisma.subagentMcpConnection.deleteMany({ where: { mcpServerId, subagent: { orgId } } }),
    prisma.globalMcpCredentials.deleteMany({ where: { mcpServerId, orgId } }),
  ]);
  const revoked = { users: users.count, agents: agents.count, subagents: subagents.count, globals: globals.count };
  await writeAuditLog({
    actorUserId: requesterId,
    eventType: "MCP_CONNECTOR_CREDENTIALS_REVOKED",
    targetId: server.id,
    description: `Revoked org ${orgId}'s stored credentials for MCP server ${server.type}`,
    metadata: { ...revoked, orgId },
  });
  // Live processes may still hold the revoked credentials; they respawn on the next call.
  // A built-in is every org's: only this org's people's sessions, and those the agents' connection
  // screens opened (routes/agents.ts). Agents' own runs share one key across orgs, so theirs end when
  // idle. A custom connector is this org's alone.
  if (isBuiltInConnector(server.type)) {
    const people = await prisma.user.findMany({ where: { orgId }, select: { id: true } });
    await evictSessions([...people.map((u) => u.id), ...pins.map((c) => `agent:${c.agentId}:${c.slug}`)], server.type);
  } else {
    await broadcastMcpRestart(server.type);
  }
  ok(res, { type: server.type, revoked });
}));


// What the admin's browser encrypts the org's credentials to.
router.get("/mcp-servers/:type/global-credentials/intake", guard({ who: ["user"], params: { type: connector.visible }, check: org.admin }), asyncHandler(async (req: Request<{ type: string }>, res: Response) => {
  const orgId = sessionOrg(req);
  const server = await orgCredentialServer(req.params.type, orgId);
  ok(res, await connectorIntake({ kind: "global", orgId, mcpServerId: server.id }, server.type));
}));

// The data plane also checks the admin against its own org admin list.
router.put("/mcp-servers/:type/global-credentials", guard({ who: ["user"], params: { type: connector.visible }, check: org.admin }), asyncHandler(async (req: Request<{ type: string }>, res: Response) => {
  const requesterId = getRequesterId(req)!;
  const box = connectorBox(req.body);
  // Every row belongs to an org: the vault seals it under that org. The admin's own org only.
  const credOrgId = sessionOrg(req);
  const org = await prisma.organization.findUnique({ where: { id: credOrgId } });
  if (!org) throw notFound("Organization not found");
  const server = await orgCredentialServer(req.params.type, credOrgId);

  await requireAdminPasskey(req, "org-connection-save", server.type);
  // Tried and sealed by the data plane, under the org.
  const sealed = await sealTypedConnector({ actorUserId: requesterId, ref: { kind: "global", orgId: credOrgId, mcpServerId: server.id }, server, box });
  const data = { ...sealed, setByUserId: requesterId };
  const row = await prisma.globalMcpCredentials.upsert({
    where: { mcpServerId_orgId: { mcpServerId: server.id, orgId: credOrgId } },
    create: { ...data, mcpServerId: server.id, orgId: credOrgId },
    update: data,
  });

  // Evict every cached MCP child whose env was baked from the OLD global
  // creds — running children belong to users who don't have personal creds
  // and were resolved via the global path. We don't track that mapping
  // explicitly, so the safe move is best-effort: nothing to do for sessions
  // not in memory; the next callTool will spawn a fresh child with new env.
  // (User-owned sessions never used these creds, so they're unaffected.)
  await evictSession("__global__", server.type).catch(() => {});

  await writeAuditLog({
    actorUserId: requesterId,
    eventType: "MCP_GLOBAL_CREDENTIALS_SET",
    targetId: server.id,
    description: `Global credentials updated for MCP server ${server.type} (org ${credOrgId})`,
  });

  ok(res, {
    type: server.type,
    orgId: credOrgId,
    updatedAt: row.updatedAt,
    setByUserId: row.setByUserId,
  });
}));

router.delete("/mcp-servers/:type/global-credentials", guard({ who: ["user"], params: { type: connector.visible }, check: org.admin }), asyncHandler(async (req: Request<{ type: string }>, res: Response) => {
  const requesterId = getRequesterId(req)!;
  // The admin's own org's row only.
  const orgIdParam = sessionOrg(req);
  const server = await orgCredentialServer(req.params.type, orgIdParam);

  await requireAdminPasskey(req, "org-connection-remove", server.type);
  const { count } = await prisma.globalMcpCredentials.deleteMany({
    where: { mcpServerId: server.id, orgId: orgIdParam },
  });
  if (count === 0) throw notFound("No global credentials set");
  await writeAuditLog({
    actorUserId: requesterId,
    eventType: "MCP_GLOBAL_CREDENTIALS_REMOVED",
    targetId: server.id,
    description: `Global credentials removed for MCP server ${server.type} (org ${orgIdParam})`,
  });
  ok(res);
}));

router.get("/mcp-servers/:type/global-credentials", guard({ who: ["user"], params: { type: connector.visible }, check: org.admin }), asyncHandler(async (req: Request<{ type: string }>, res: Response) => {
  // The admin's own org's row only.
  const orgIdParam = sessionOrg(req);
  const server = await orgCredentialServer(req.params.type, orgIdParam);
  const row = await prisma.globalMcpCredentials.findFirst({
    where: { mcpServerId: server.id, orgId: orgIdParam },
  });
  if (!row) {
    ok(res, { type: server.type, orgId: orgIdParam, hasCredentials: false });
    return;
  }
  // Field names only, from the connector's credential form, so the admin UI can show "[set]"
  // indicators: claw-auth never opens the row. Admin sets new creds via PUT.
  const definition = await resolveConnectorDefinition(server.type, orgIdParam).catch(() => undefined);
  ok(res, {
    type: server.type,
    orgId: orgIdParam,
    hasCredentials: true,
    credentialKeys: (definition?.credentialFields ?? []).map((field) => field.name),
    updatedAt: row.updatedAt,
    setByUserId: row.setByUserId,
  });
}));

// ── Shared provider credentials (org-level, bound to selected agents) ───────
// One stored OAuth bundle / API key (e.g. "Team Codex") referenced by many
// agents via AgentProviderCredentials.sharedCredentialId. Kills the per-agent
// token-copy pattern where every re-auth of one copy invalidated the others.

const SHAREABLE_PROVIDERS = new Set(["codex", "claude", "copilot", "openrouter", "litellm"]);

router.get("/provider-credentials", guard({ who: ["user"], check: org.agentAdmin }), asyncHandler(async (req: Request, res: Response) => {
  const rows = await sharedProviderCredentialRepository.listByOrg(sessionOrg(req));
  ok(res, rows.map((r) => ({
    id: r.id,
    provider: r.provider,
    name: r.name,
    model: r.model,
    authType: r.authType,
    hasKey: Boolean(r.encryptedKey),
    ownerUserId: r.ownerUserId,
    updatedAt: r.updatedAt,
    boundAgents: r.agentBindings.map((b) => ({
      agentId: b.agentId,
      slug: b.agent.slug,
      name: b.agent.name,
      modelOverride: b.model,
    })),
  })));
}));

/** A shared credential of the admin's org and an agent of it (bind, unbind, adopt). */
const CREDENTIAL_AGENT = {
  who: ["user"],
  params: { id: credential.shared },
  body: { agentId: orgAgent },
  check: org.agentAdmin,
} as const satisfies GuardSpec;

/** Promote an agent's existing DEDICATED credential into a shared org
 *  credential and re-bind that agent to it. The natural creation flow: connect
 *  the provider on one agent via the existing UI, then promote + bind others. */
router.post("/provider-credentials/promote", guard({ who: ["user"], body: { agentId: orgAgent }, check: org.agentAdmin }), asyncHandler(async (req: Request, res: Response) => {
  const requesterId = getRequesterId(req)!;
  const { agentId, provider, name, platform, sharedId, approval } = req.body as { agentId?: string; provider?: string; name?: string; platform?: boolean; sharedId?: string; approval?: unknown };
  if (!agentId || !provider || !name?.trim()) throw badRequest("agentId, provider and name are required");
  if (!SHAREABLE_PROVIDERS.has(provider)) throw badRequest(`provider must be one of: ${[...SHAREABLE_PROVIDERS].join(", ")}`);
  const agent = await prisma.agent.findUnique({ where: { id: agentId }, select: { id: true, orgId: true, slug: true } });
  if (!agent || agent.orgId !== sessionOrg(req)) throw notFound("Agent not found");
  // Read the RAW row (not the materialized view) — promoting a binding would
  // otherwise copy the other shared cred's material into a new row.
  const raw = await prisma.agentProviderCredentials.findUnique({
    where: { agentId_provider: { agentId, provider } },
  });
  if (!raw?.encryptedKey || raw.sharedCredentialId) throw badRequest("Agent has no dedicated credential for this provider to promote");
  if (platform) throw badRequest("A shared credential belongs to one org");
  // The data plane copies the agent's key to the new shared row on the admin's passkey's
  // approval; claw-auth never opens it. First call: the row is made and the browser gets what
  // to approve; the second (with sharedId and the approval) copies.
  const settings = { model: raw.model, baseUrl: raw.baseUrl, authType: raw.authType, reasoningEffort: raw.reasoningEffort };
  const copied = await copyToShared({
    actor: { orgId: agent.orgId, userId: requesterId },
    from: agentCredentialScope(agent.orgId, agent.id, provider),
    sharedId,
    approval,
    settings,
    create: () => sharedProviderCredentialRepository.create({
      orgId: agent.orgId,
      provider,
      name: name.trim(),
      ...settings,
      ownerUserId: requesterId,
    }),
  });
  if (copied.status === "approve") {
    ok(res, { needsApproval: true, sharedId: copied.sharedId, share: copied.share });
    return;
  }
  const shared = (await sharedProviderCredentialRepository.findById(copied.sharedId))!;
  await agentProviderCredentialsRepository.bindShared(agentId, provider, shared.id, {
    model: null, // shared default applies; set an override via bind if needed
    reasoningEffort: null,
  });
  await writeAuditLog({
    actorUserId: requesterId,
    eventType: "PROVIDER_CREDENTIAL_PROMOTED",
    targetId: shared.id,
    description: `Promoted ${provider} credential from agent ${agent.slug} to shared "${name.trim()}"`,
  });
  ok(res, { id: shared.id, provider, name: shared.name });
}));

router.post("/provider-credentials/:id/bind", guard(CREDENTIAL_AGENT), asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
  const requesterId = getRequesterId(req)!;
  const { agentId, model, reasoningEffort } = req.body as { agentId?: string; model?: string; reasoningEffort?: string };
  if (!agentId) throw badRequest("agentId is required");
  const shared = await sharedProviderCredentialRepository.findById(req.params.id);
  if (!shared || shared.orgId !== sessionOrg(req)) throw notFound("Shared credential not found");
  const agent = await prisma.agent.findUnique({ where: { id: agentId }, select: { id: true, orgId: true, slug: true } });
  if (!agent) throw notFound("Agent not found");
  if (agent.orgId !== shared.orgId) throw forbidden("Agent and credential belong to different orgs");
  const settings = { model: model?.trim() || null, reasoningEffort: reasoningEffort?.trim() || null };
  // The approval names them as words of one line, "-" for none.
  if ([settings.model, settings.reasoningEffort].some((v) => v && (v === "-" || /\s/.test(v)))) throw badRequest("model and reasoningEffort can't have spaces or be \"-\"");
  await requireAdminPasskey(req, "shared-key-bind", [shared.id, agentId, settings.model ?? "-", settings.reasoningEffort ?? "-"].join(" "), "agent-admin");
  await agentProviderCredentialsRepository.bindShared(agentId, shared.provider, shared.id, settings);
  await writeAuditLog({
    actorUserId: requesterId,
    eventType: "PROVIDER_CREDENTIAL_BOUND",
    targetId: shared.id,
    description: `Bound agent ${agent.slug} to shared ${shared.provider} credential "${shared.name}"`,
  });
  ok(res, { agentId, provider: shared.provider, sharedCredentialId: shared.id });
}));

router.post("/provider-credentials/:id/unbind", guard(CREDENTIAL_AGENT), asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
  const requesterId = getRequesterId(req)!;
  const { agentId } = req.body as { agentId?: string };
  if (!agentId) throw badRequest("agentId is required");
  const shared = await sharedProviderCredentialRepository.findById(req.params.id);
  if (!shared || shared.orgId !== sessionOrg(req)) throw notFound("Shared credential not found");
  await requireAdminPasskey(req, "shared-key-unbind", `${shared.id} ${agentId}`, "agent-admin");
  const { count } = await prisma.agentProviderCredentials.deleteMany({
    where: { agentId, provider: shared.provider, sharedCredentialId: shared.id },
  });
  if (count === 0) throw notFound("Agent is not bound to this credential");
  await writeAuditLog({
    actorUserId: requesterId,
    eventType: "PROVIDER_CREDENTIAL_UNBOUND",
    targetId: shared.id,
    description: `Unbound agent ${agentId} from shared ${shared.provider} credential "${shared.name}"`,
  });
  ok(res);
}));

/** Re-auth path: after reconnecting the provider on ONE agent (existing UI
 *  flow writes a fresh dedicated bundle to that agent), adopt that bundle into
 *  the shared row and re-bind the agent. Every bound agent picks up the new
 *  session on its next run — no per-agent reconnects. */
// The credential and the agent are both checked to be the admin's org before anything is read.
router.post("/provider-credentials/:id/adopt", guard(CREDENTIAL_AGENT), asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
  const requesterId = getRequesterId(req)!;
  const { agentId, approval } = req.body as { agentId?: string; approval?: unknown };
  if (!agentId) throw badRequest("agentId is required");
  const shared = await sharedProviderCredentialRepository.findById(req.params.id);
  if (!shared || shared.orgId !== sessionOrg(req)) throw notFound("Shared credential not found");
  const raw = await prisma.agentProviderCredentials.findUnique({
    where: { agentId_provider: { agentId, provider: shared.provider } },
  });
  if (!raw?.encryptedKey || raw.sharedCredentialId) throw badRequest("Agent has no fresh dedicated credential to adopt — reconnect the provider on it first");
  const agent = await prisma.agent.findUniqueOrThrow({ where: { id: agentId }, select: { orgId: true } });
  if (agent.orgId !== shared.orgId) throw forbidden("Agent and credential belong to different orgs");
  // The data plane copies the agent's key into the shared row on the admin's passkey's
  // approval; claw-auth never opens it. The key is sealed for the row's owner, so the admin
  // adopting it becomes the owner with the new key (as re-connecting it would make them).
  const copied = await copyToShared({
    actor: { orgId: agent.orgId, userId: requesterId },
    from: agentCredentialScope(agent.orgId, agentId, shared.provider),
    sharedId: shared.id,
    approval,
    settings: { authType: raw.authType },
    takesOver: true,
    create: () => Promise.reject(new Error("adopt fills an existing shared credential")),
  });
  if (copied.status === "approve") {
    ok(res, { needsApproval: true, sharedId: copied.sharedId, share: copied.share });
    return;
  }
  await agentProviderCredentialsRepository.bindShared(agentId, shared.provider, shared.id, {
    model: raw.model,
    reasoningEffort: raw.reasoningEffort,
  });
  await writeAuditLog({
    actorUserId: requesterId,
    eventType: "PROVIDER_CREDENTIAL_ADOPTED",
    targetId: shared.id,
    description: `Adopted fresh ${shared.provider} credential from agent ${agentId} into shared "${shared.name}"`,
  });
  ok(res);
}));

router.delete("/provider-credentials/:id", guard({ who: ["user"], params: { id: credential.shared }, check: org.agentAdmin }), asyncHandler(async (req: Request<{ id: string }>, res: Response) => {
  const requesterId = getRequesterId(req)!;
  const shared = await sharedProviderCredentialRepository.findById(req.params.id);
  if (!shared || shared.orgId !== sessionOrg(req)) throw notFound("Shared credential not found");
  const bindings = await sharedProviderCredentialRepository.countBindings(shared.id);
  if (bindings > 0) throw conflict(`Credential has ${bindings} bound agent(s) — unbind them first`);
  await requireAdminPasskey(req, "shared-key-delete", shared.id, "agent-admin");
  await sharedProviderCredentialRepository.delete(shared.id);
  await writeAuditLog({
    actorUserId: requesterId,
    eventType: "PROVIDER_CREDENTIAL_DELETED",
    targetId: shared.id,
    description: `Deleted shared ${shared.provider} credential "${shared.name}"`,
  });
  ok(res);
}));

// ── Agent Dashboard (single payload endpoint) ───────────────────────────────

// Admin-only: guarded by the router-level `requireAgentAdmin` default-deny above
// (WAPT PY-JP-004 — this org-wide dashboard exposed cross-user data to any
// authenticated caller). The non-admin surfaces (/v3/home, /v3/dashboard) call
// this too but degrade gracefully — the cards render "—" on the 403 (see
// AgentsDashboardPageV3). Do NOT re-open this to non-admins.
router.get("/dashboard", guard({ who: ["user"], check: orgView }), asyncHandler(async (req: Request, res: Response) => {
  // The session org's agents and runs only (admins are per org).
  const orgId = sessionOrg(req);
  const window = windowFromDays(req.query["days"] ?? "30");
  const cutoff = window?.start ?? null;
  const limit = parseIntParam(req.query["topUsersLimit"], 10, 1, 50);

  const [agentStats, overview, agentRunStats, rawUserActivity, ratingStats, agentsForDashboard, skillUsage, subagentUsage] = await Promise.all([
    agentRepository.dashboardStats(orgId),
    agentRunRepository.globalOverviewStats(cutoff, orgId),
    agentRunRepository.runStatsByAgent(cutoff, orgId),
    agentRunRepository.userActivityBreakdown(cutoff, limit, orgId),
    agentRunRepository.ratingStatsByAgent(cutoff, orgId),
    agentRepository.listForDashboard(orgId),
    agentRepository.skillUsageByGlobalAgents(orgId),
    agentRepository.subagentUsageByGlobalAgents(orgId),
  ]);

  const ratingBySlug = new Map(ratingStats.map((r) => [r.agentSlug, r] as const));
  const runStatsBySlug = new Map(agentRunStats.map((r) => [r.agentSlug, r] as const));

  const buildRow = (slug: string, run: typeof agentRunStats[number] | undefined, meta: typeof agentsForDashboard[number] | undefined) => {
    const rating = ratingBySlug.get(slug);
    return {
      agentSlug: slug,
      totalRuns: run?.totalRuns ?? 0,
      uniqueUsers: run?.uniqueUsers ?? 0,
      completedRuns: run?.completedRuns ?? 0,
      failedRuns: run?.failedRuns ?? 0,
      avgDurationMs: run?.avgDurationMs ?? null,
      totalTokensIn: run?.totalTokensIn ?? 0,
      totalTokensOut: run?.totalTokensOut ?? 0,
      upCount: rating?.upCount ?? 0,
      downCount: rating?.downCount ?? 0,
      ratedCount: rating?.ratedCount ?? 0,
      negativeRate: rating?.negativeRate ?? 0,
      agentName: meta?.name ?? slug,
      agentScope: meta?.scope ?? null,
      agentEnabled: meta?.enabled ?? null,
      agentRegistered: meta?.spacesAppId != null,
      ownerEmail: meta?.owner?.email ?? null,
    };
  };

  // Only include global-scope agents; orphan slugs (deleted) appended below.
  const agentTable = agentsForDashboard
    .filter((meta) => meta.scope === "global")
    .map((meta) => buildRow(meta.slug, runStatsBySlug.get(meta.slug), meta));

  // Runs for slugs not in agents table (deleted agents, typos) — append at end.
  for (const run of agentRunStats) {
    if (!agentsForDashboard.some((a) => a.slug === run.agentSlug)) {
      agentTable.push(buildRow(run.agentSlug, run, undefined));
    }
  }

  agentTable.sort((a, b) => b.totalRuns - a.totalRuns || a.agentName.localeCompare(b.agentName));

  const agents = agentsForDashboard.map((a) => ({
    id: a.id,
    slug: a.slug,
    name: a.name,
    description: a.description,
    scope: a.scope,
    enabled: a.enabled,
    ownerUserId: a.ownerUserId,
    spacesAppId: a.spacesAppId,
    createdAt: a.createdAt,
    promotedAt: a.promotedAt,
    owner: a.owner,
    _count: a._count,
  }));

  // Build unified user activity rows: top users + per-agent breakdown (global agents only)
  const userActivityBreakdown = rawUserActivity.map((u) => {
    const agentRows = u.perAgent
      .filter((a) => {
        const meta = agentsForDashboard.find((m) => m.slug === a.agentSlug);
        return meta?.scope === "global";
      })
      .map((a) => {
      const meta = agentsForDashboard.find((m) => m.slug === a.agentSlug);
      return {
        agentSlug: a.agentSlug,
        agentName: meta?.name ?? a.agentSlug,
        agentScope: "global" as const,
        agentEnabled: meta?.enabled ?? null,
        agentRegistered: meta?.spacesAppId != null,
        owned: false,
        runCount: a.runCount,
        completedRuns: a.completedRuns,
        failedRuns: a.failedRuns,
        avgDurationMs: a.avgDurationMs,
        lastRunAt: a.lastRunAt,
        totalTokens: a.tokensIn + a.tokensOut,
      };
    });

    return {
      userId: u.userId,
      name: u.name,
      email: u.email,
      totalRuns: u.totalRuns,
      uniqueAgents: u.uniqueAgents,
      totalTokensIn: u.totalTokensIn,
      totalTokensOut: u.totalTokensOut,
      agents: agentRows,
    };
  });

  ok(res, {
    agentStats,
    overview,
    agentTable,
    agents,
    userActivityBreakdown,
    skillUsage,
    subagentUsage,
  });
}));

// ── Project Insights ─────────────────────────────────────────────────────────

/** GET /api/v1/admin/dashboard/projects?days=all
 *  Returns distinct projects seen in agent_runs (for the dropdown). */
router.get("/dashboard/projects", guard({ who: ["user"], check: orgView }), asyncHandler(async (req: Request, res: Response) => {
  const orgId = sessionOrg(req);
  const window = windowFromDays(req.query["days"] ?? "all");
  const cutoff = window?.start ?? null;
  const projects = await agentRunRepository.listProjectsForDashboard(cutoff, orgId);
  ok(res, projects);
}));

/** GET /api/v1/admin/dashboard/project-insights?projectId=...&days=30
 *  Returns agent usage, top users, and skill usage scoped to one project. */
router.get("/dashboard/project-insights", guard({ who: ["user"], check: orgView }), asyncHandler(async (req: Request, res: Response) => {
  const projectId = req.query["projectId"] as string | undefined;
  if (!projectId) throw badRequest("projectId is required");
  // The session org's runs in the project only (admins are per org).
  const orgId = sessionOrg(req);
  const window = windowFromDays(req.query["days"] ?? "30");
  const cutoff = window?.start ?? null;

  const [agentUsage, topUsers, skillUsage, subagentUsage] = await Promise.all([
    agentRunRepository.projectAgentUsage(projectId, cutoff, orgId),
    agentRunRepository.projectTopUsers(projectId, cutoff, 10, orgId),
    agentRunRepository.projectSkillUsage(projectId, cutoff, orgId),
    agentRunRepository.projectSubagentUsage(projectId, cutoff, orgId),
  ]);

  // Enrich agent rows with name / scope / enabled from agent metadata
  const agentMeta = await agentRepository.listForDashboard(orgId);
  const metaBySlug = new Map(agentMeta.map((a) => [a.slug, a]));
  const enrichedAgentUsage = agentUsage.map((r) => ({
    ...r,
    agentName: metaBySlug.get(r.agentSlug)?.name ?? r.agentSlug,
    agentEnabled: metaBySlug.get(r.agentSlug)?.enabled ?? null,
    agentScope: (metaBySlug.get(r.agentSlug)?.scope ?? null) as "global" | "personal" | null,
  }));

  ok(res, { projectId, agentUsage: enrichedAgentUsage, topUsers, skillUsage, subagentUsage });
}));

// ── xyne-doctor PR / commit counts from Bitbucket ──────────────────────────
// Returns the live count of PRs and commits authored by the bot identity
// (default `john.doe@gmail.com`) in Bitbucket Server. The service caches
// for ~15 min and warms a background refresh on startup, so this endpoint is
// effectively a memory read.
// Open to any authenticated user — the dashboard renders this card for
// everyone, not just admins. Same rationale as /dashboard above.
// Disabled: not org-scoped (the xyne-doctor bot's Bitbucket counts, shared by every org). The bot
// authors every org's sandbox commits and PRs, and the counts carry no org to filter by.
// router.get("/dashboard/bitbucket-stats", asyncHandler(async (_req: Request, res: Response) => {
//   const data = await getDoctorBitbucketStats();
//   ok(res, data);
// }));

export { router as adminRouter };
