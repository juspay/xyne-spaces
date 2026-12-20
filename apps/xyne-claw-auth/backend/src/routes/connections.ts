import { Router, type Request, type Response } from "express";
import { sealedMcpCredential, sealMcpCredentials } from "../lib/mcp-credential-vault.js";
import { asyncHandler, ok, badRequest, notFound, HttpError, unauthorized } from "../lib/http.js";
import { isUsableInOrg, isVisibleInOrg, userOrgId } from "../lib/connector-visibility.js";
import { prisma } from "../db.js";
import { CONFIG } from "../config.js";
import { validateCredentials } from "../validation.js";
import { verifyMcpCredentials } from "../lib/mcp-credential-verify.js";
import { availabilityForServerIds } from "../lib/connector-availability.js";
import { evictSession } from "../mcp/runner.js";
import { recordServerTools } from "../tool-sync.js";
import { DataPlaneError } from "../lib/data-plane.js";
import { deviceSignatureOf, storedConnectionHealth, storedConnectionTools, type StoredConnection } from "../lib/mcp-connection-relay.js";
import { getCanonicalRequesterId } from "../middleware/pin-user-id-param.js";
import { getWorkspaceIdForUser, requestWorkspaceHint } from "../lib/spaces-db.js";
import { verifiedUser } from "../middleware/require-auth.js";
import { guard } from "../acl/guard.js";
import { isPerson, principalOf, type Principal } from "../acl/principal.js";
import { mayPruneCatalog } from "../lib/catalog-prune.js";
import * as userAcl from "../acl/policies/user.js";

import { createLogger } from "../logger.js";
const log = createLogger("connections");

const router = Router();

/** A connection of the person's own. */
async function connection(p: Principal, id: string): Promise<boolean> {
  return isPerson(p) && !!(await prisma.userMcpConnection.findFirst({ where: { id, userId: { in: [...p.ids] } }, select: { id: true } }));
}

// Route parameters may contain the verified raw Spaces membership ID. Never
// use that ID for persistence: all Claw connection rows are keyed by the
// canonical identity that requireAuth placed in x-user-id.
function canonicalUserId(req: Request): string {
  const userId = getCanonicalRequesterId(req);
  if (!userId) throw unauthorized("authenticated user required");
  return userId;
}

router.get("/:userId/connections", guard({ who: ["user"], params: { userId: userAcl.self } }), asyncHandler(async (req: Request<{ userId: string }>, res: Response) => {
  const userId = canonicalUserId(req);

  const connections = await prisma.userMcpConnection.findMany({
    where: { userId },
    include: { mcpServer: true },
    orderBy: { createdAt: "desc" },
  });

  const data = connections.map((c: typeof connections[number]) => ({
    id: c.id,
    userId: c.userId,
    mcpServerId: c.mcpServerId,
    mcpServer: c.mcpServer,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  }));

  ok(res, data);
}));

// GET /:userId/connections/availability
router.get("/:userId/connections/availability", guard({ who: ["user"], params: { userId: userAcl.self } }), asyncHandler(async (req: Request<{ userId: string }>, res: Response) => {
  const userId = canonicalUserId(req);
  const servers = await prisma.mcpServer.findMany({ where: { enabled: true }, select: { id: true, type: true } });
  const availability = await availabilityForServerIds(userId, servers.map((s) => s.id));

  ok(
    res,
    servers.map((server) => ({
      mcpServerId: server.id,
      type: server.type,
      personal: availability.personal.has(server.id),
      org: availability.org.has(server.id),
    })),
  );
}));

router.post("/:userId/connections", guard({ who: ["user"], params: { userId: userAcl.self } }), asyncHandler(async (req: Request<{ userId: string }>, res: Response) => {
  const userId = canonicalUserId(req);
  const { mcpServerId, credentials } = req.body as {
    mcpServerId?: string;
    credentials?: Record<string, unknown>;
  };

  if (!mcpServerId || typeof mcpServerId !== "string") {
    throw badRequest("mcpServerId is required");
  }

  if (!credentials || typeof credentials !== "object") {
    throw badRequest("credentials is required and must be an object");
  }

  const serverExists = await prisma.mcpServer.findUnique({ where: { id: mcpServerId }, include: { custom: { select: { orgId: true, status: true } } } });
  const orgId = await userOrgId(userId);
  if (!serverExists || !isVisibleInOrg(serverExists, orgId)) {
    throw notFound("MCP server not found");
  }
  if (!isUsableInOrg(serverExists, orgId)) {
    throw badRequest("This MCP server is waiting for an org admin's approval");
  }

  const validation = await validateCredentials(serverExists.type, orgId, credentials);
  if (!validation.valid) {
    throw badRequest(validation.error);
  }

  await evictSession(userId, serverExists.type).catch(() => {});
  const verification = await verifyMcpCredentials({
    sessionKey: userId,
    serverType: serverExists.type,
    orgId,
    serverName: serverExists.name,
    credentials: credentials as Record<string, unknown>,
  });
  if (!verification.ok) {
    throw new HttpError(verification.kind === "rejected" ? 400 : 502, verification.message);
  }

  const sealed = await sealMcpCredentials({ kind: "user", userId, mcpServerId }, credentials as Record<string, unknown>);

  const connection = await prisma.userMcpConnection.upsert({
    where: { userId_mcpServerId: { userId, mcpServerId } },
    create: { userId, mcpServerId, ...sealed },
    update: sealed,
    include: { mcpServer: true },
  });

  // Evict any cached MCP session for this user+server: it was started with
  // the old credentials. The tool catalog is filled from the connect screen's
  // signed list (POST …/tools) or the first run's listing: nothing here uses
  // the credentials after sealing them.
  await evictSession(userId, serverExists.type).catch((err) => {
    log.error(`[connections] evictSession failed for ${serverExists.type}:`, err);
  });

  res.status(201).json({
    success: true,
    data: {
      id: connection.id,
      userId: connection.userId,
      mcpServerId: connection.mcpServerId,
      mcpServer: connection.mcpServer,
      createdAt: connection.createdAt,
      updatedAt: connection.updatedAt,
    },
  });
}));

router.delete("/:userId/connections/:id", guard({ who: ["user"], params: { userId: userAcl.self, id: connection } }), asyncHandler(async (req: Request<{ userId: string; id: string }>, res: Response) => {
  const userId = canonicalUserId(req);
  const id = req.params.id;

  const connection = await prisma.userMcpConnection.findFirst({
    where: { id, userId },
    include: { mcpServer: true },
  });

  if (!connection) {
    throw notFound("Connection not found");
  }

  await prisma.userMcpConnection.delete({ where: { id } });

  // Drop any cached MCP client/transport for this (user, serverType) pair so
  // the next listTools/callTool doesn't hit a stale bearer token.
  await evictSession(userId, connection.mcpServer.type).catch((err) => {
    log.error(`[connections] evictSession failed for ${connection.mcpServer.type}:`, err);
  });

  ok(res);
}));

/**
 * The user's own stored connection, as the data plane runs it. Null when there is none, or it
 * is still on claw-auth's own key (the person reconnects).
 */
async function storedUserConnection(userId: string, id: string): Promise<StoredConnection | null> {
  const connection = await prisma.userMcpConnection.findFirst({ where: { id, userId }, include: { mcpServer: true } });
  if (!connection) return null;
  const sealed = await sealedMcpCredential({ kind: "user", userId, mcpServerId: connection.mcpServerId }, connection);
  if (!sealed) {
    log.error(`[connections] connection ${id} is not vault-sealed`);
    return null;
  }
  return { sessionUserId: userId, serverType: connection.mcpServer.type, sealed, owner: "user" };
}

/** The data plane refused or failed: its reason for a refusal (the browser signs again), 502 otherwise. */
function sendDataPlaneFailure(res: Response, err: unknown, label: string): void {
  if (err instanceof DataPlaneError && err.status < 500) {
    res.status(err.status).json({ success: false, error: err.reason ?? "refused" });
    return;
  }
  log.error(`[connections] ${label}:`, err);
  res.status(502).json({ success: false, error: "Connection service unavailable" });
}

/**
 * Health check on the user's stored connection, run by the data plane under the browser's
 * device signature (header x-claw-device-signature) over
 * { op: "connection", server, owner: "user", action: "health" }. claw-auth never opens it.
 */
router.get("/:userId/connections/:id/health", guard({ who: ["user"], params: { userId: userAcl.self, id: connection } }), async (req: Request<{ userId: string; id: string }>, res: Response) => {
  try {
    const userId = canonicalUserId(req);
    const deviceSignature = deviceSignatureOf(req.headers);
    if (!deviceSignature) {
      res.status(403).json({ success: false, error: "device-signature-required" });
      return;
    }
    const connection = await storedUserConnection(userId, req.params.id);
    if (!connection) {
      res.status(404).json({ success: false, error: "Connection not found" });
      return;
    }
    res.json({ success: true, data: await storedConnectionHealth(userId, connection, { deviceSignature }) });
  } catch (err) {
    sendDataPlaneFailure(res, err, "health check error");
  }
});

/**
 * The tools of the user's stored connection, listed by the data plane under the browser's
 * device signature (header x-claw-device-signature) over
 * { op: "connection", server, owner: "user", action: "list" }. The connect screen calls it right
 * after connecting: it is what fills the tool catalog (tool-sync.ts) for the agent-config picker.
 */
router.post("/:userId/connections/:id/tools", guard({ who: ["user"], params: { userId: userAcl.self, id: connection } }), async (req: Request<{ userId: string; id: string }>, res: Response) => {
  try {
    const userId = canonicalUserId(req);
    const deviceSignature = deviceSignatureOf(req.headers);
    if (!deviceSignature) {
      res.status(403).json({ success: false, error: "device-signature-required" });
      return;
    }
    const connection = await storedUserConnection(userId, req.params.id);
    if (!connection) {
      res.status(404).json({ success: false, error: "Connection not found" });
      return;
    }
    const tools = await storedConnectionTools(userId, connection, { deviceSignature });
    const prune = await mayPruneCatalog(principalOf(req), connection.serverType);
    await recordServerTools(connection.serverType, tools, { prune }).catch((err: unknown) =>
      log.error(`[connections] catalog record failed for ${connection.serverType}:`, err),
    );
    res.json({ success: true, data: { tools } });
  } catch (err) {
    sendDataPlaneFailure(res, err, "tool list error");
  }
});

router.post("/:userId/connections/auto-connect-spaces", guard({ who: ["user"], params: { userId: userAcl.self } }), asyncHandler(async (req: Request<{ userId: string }>, res: Response) => {
  const userId = canonicalUserId(req);
  const { spacesToken: bodyToken } = req.body as { spacesToken?: string };

  // Accept token from body OR from httpOnly cookie (forwarded by proxy).
  // Spaces authV2 puts the JWT in `xyne_ws_<workspaceId>_token` (picked via
  // `xyne_last_workspace`). The legacy `google_access_token` cookie is a
  // fallback — only use it if it looks like a JWT, since during the
  // pending-auth window it holds a JSON blob.
  const cookie = req.headers.cookie ?? "";
  const readCookie = (name: string): string | undefined => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = cookie.match(new RegExp(`(?:^|;[ \t]*)${escaped}=([^;]*)`));
    return m?.[1] ? decodeURIComponent(m[1]) : undefined;
  };
  const lastWorkspace = readCookie("xyne_last_workspace");
  const workspaceToken = lastWorkspace ? readCookie(`xyne_ws_${lastWorkspace}_token`) : undefined;
  const legacyRaw = readCookie("google_access_token");
  const legacyJwt = legacyRaw && legacyRaw.split(".").length === 3 ? legacyRaw : undefined;
  const cookieToken = workspaceToken ?? legacyJwt;
  const sessionId = readCookie("user_session_id");

  // Only the caller's own token is stored: the cookie Spaces just verified as this person
  // (requireAuth's session branch). A body token is taken only when it is that same token, so a
  // caller can't file someone else's Spaces JWT under their own connection.
  const ownSession = verifiedUser(req)?.via === "session";
  if (!ownSession || !cookieToken) {
    throw badRequest("a Spaces session cookie is required");
  }
  if (bodyToken && bodyToken !== cookieToken) {
    throw badRequest("spacesToken must be the signed-in session's own token");
  }
  const spacesToken = cookieToken;

  const serverType = "xyne-spaces";
  let server = await prisma.mcpServer.findFirst({ where: { type: serverType } });
  if (!server) {
    server = await prisma.mcpServer.create({
      data: { name: "Xyne Spaces", type: serverType, url: "", description: "Internal Xyne Spaces platform integration" },
    });
  }

  const credentials: Record<string, string> = { url: CONFIG.spacesInternalUrl, token: spacesToken };
  if (sessionId) credentials["sessionId"] = sessionId;
  // workspaceId is required by Spaces' legacy auth.ts middleware: it only
  // looks at `req.cookies.xyne_session` *after* confirming `workspaceId` is
  // present (header or `xyne_last_workspace` cookie). Without it the
  // session-refresh path is skipped entirely → 401 once the JWT expires.
  const resolvedWorkspaceId = lastWorkspace
    ?? await getWorkspaceIdForUser(userId, "require-auth", requestWorkspaceHint(req)).catch(() => null);
  if (resolvedWorkspaceId) credentials["workspaceId"] = resolvedWorkspaceId;
  // TEMP [sid-debug] — remove after verifying
  log.info(`[sid-debug] auto-connect-spaces storing credentials keys=[${Object.keys(credentials).join(",")}] (no values)`);
  const sealed = await sealMcpCredentials({ kind: "user", userId, mcpServerId: server.id }, credentials);

  const connection = await prisma.userMcpConnection.upsert({
    where: { userId_mcpServerId: { userId, mcpServerId: server.id } },
    create: { userId, mcpServerId: server.id, ...sealed },
    update: sealed,
    include: { mcpServer: true },
  });

  // Evict the cached MCP child so its baked-in env (XYNE_SPACES_SESSION_ID,
  // XYNE_SPACES_TOKEN) is replaced with the freshly stored creds on the
  // next mcp/call. Without this, the child keeps its original env forever
  // and Spaces 401s once the original token expires (sessionId never gets
  // sent because the child was spawned with an empty/stale one).
  await evictSession(userId, serverType).catch((err) => {
    log.error(`[connections] evictSession failed for ${serverType}:`, err);
  });

  log.info(`[connections] Auto-connected xyne-spaces for user ${userId}`);
  ok(res, { id: connection.id, mcpServer: connection.mcpServer });
}));

export { router as connectionsRouter };
