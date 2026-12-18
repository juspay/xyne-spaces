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
import * as mcpConnection from "../acl/policies/mcp-connection.js";

import { createLogger } from "../logger.js";
const log = createLogger("connections");

const router = Router();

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

router.delete("/:userId/connections/:id", guard({ who: ["user"], params: { userId: userAcl.self, id: mcpConnection.own } }), asyncHandler(async (req: Request<{ userId: string; id: string }>, res: Response) => {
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
router.get("/:userId/connections/:id/health", guard({ who: ["user"], params: { userId: userAcl.self, id: mcpConnection.own } }), async (req: Request<{ userId: string; id: string }>, res: Response) => {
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
router.post("/:userId/connections/:id/tools", guard({ who: ["user"], params: { userId: userAcl.self, id: mcpConnection.own } }), async (req: Request<{ userId: string; id: string }>, res: Response) => {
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

  const serverType = "xyne-spaces";
  let server = await prisma.mcpServer.findFirst({ where: { type: serverType } });
  if (!server) {
    server = await prisma.mcpServer.create({
      data: { name: "Xyne Spaces", type: serverType, url: "", description: "Internal Xyne Spaces platform integration" },
    });
  }

  // The row marks Spaces as connected and holds no user credential: Spaces
  // tools run as the run's agent (lib/credentials-loader.ts).
  const credentials: Record<string, string> = { url: CONFIG.spacesInternalUrl };
  const resolvedWorkspaceId = await getWorkspaceIdForUser(userId, "require-auth", requestWorkspaceHint(req)).catch(() => null);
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

  // Evict the cached MCP child so the next mcp/call spawns it afresh.
  await evictSession(userId, serverType).catch((err) => {
    log.error(`[connections] evictSession failed for ${serverType}:`, err);
  });

  log.info(`[connections] Auto-connected xyne-spaces for user ${userId}`);
  ok(res, { id: connection.id, mcpServer: connection.mcpServer });
}));

export { router as connectionsRouter };
