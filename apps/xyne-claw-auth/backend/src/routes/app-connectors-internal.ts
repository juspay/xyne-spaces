/**
 * Connectors for Spaces artifact apps.
 *
 * An app running in the dashboard can only reach Spaces (`/api/sdk/*`); the
 * Spaces backend relays here with its service assertion and the viewer's Spaces user id
 * and workspace, which we resolve to their Claw user (the same identity ladder requireAuth
 * uses for a Spaces session), and the request runs as that person. We resolve the VIEWER's own connection and the data plane runs the MCP tool
 * (lib/mcp-connection-relay.ts) under the viewer's "app-connectors" delegation
 * for that connector, a standing grant they signed in their browser; without
 * it the data plane refuses (409 not_allowed here). We hand back text. The
 * credential never reaches the app, nor claw-auth.
 *
 * v1 is deliberately narrow:
 *  - Read-only. A tool in the definition's writeTools is refused (403), even
 *    though callTool itself would run it — the /mcp/call path forces "ask" for
 *    those (routes/mcp.ts) and there is no approval card for an app to show.
 *  - As the viewer, never as an agent. loadEffectiveCredentials is called with
 *    NO agent slug, so only the user's UserMcpConnection or the org's
 *    GlobalMcpCredentials (its fallback, lib/connector-availability.ts) can answer — never creds an
 *    agent owner pinned for their agent.
 *  - Platform-internal servers are invisible (404), see PLATFORM_INTERNAL_TYPES.
 *
 * Every failure is `{ success:false, code, error }` so Spaces can map `code`
 * onto its SDK error envelope without parsing prose.
 */
import { EXTRA_CONNECTORS } from "../mcp/extra-connectors.js";
import { createHash } from "node:crypto";
import { Router, type NextFunction, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { prisma } from "../db.js";
import { asyncHandler, ok, HttpError } from "../lib/http.js";
import { errMsg } from "../lib/errors.js";
import { availabilityForServerIds } from "../lib/connector-availability.js";
import { isUsableInOrg, userOrgId } from "../lib/connector-visibility.js";
import { loadEffectiveCredentials, type EffectiveCredentials } from "../lib/credentials-loader.js";
import { isWriteTool, resolveConnectorDefinition } from "../mcp/connector-definitions.js";
import { callTool, listToolsForUser } from "../mcp/runner.js";
import { DataPlaneError } from "../lib/data-plane.js";
import { NoConnectionError, runApprovedMcpWrite, storedConnectionTools } from "../lib/mcp-connection-relay.js";
import { getOAuthProvider, isOAuthConnector } from "./oauth-token.js";
import { ensureUserExists, resolveClawUserIdForSpacesIdentity } from "../lib/users-jit.js";
import { createLogger } from "../logger.js";
import { guard } from "../acl/guard.js";
import { enterAs, principalOf } from "../acl/principal.js";
import { userPrincipal } from "../acl/identity.js";

const log = createLogger("app-connectors-internal");

/**
 * Claw's own plumbing, not services a user connected. Each one short-circuits
 * in lib/credentials-loader.ts to a credential the user never handed over:
 *  - xyne-spaces: the viewer's LIVE Spaces
 *    session — exposing them would give an app a second, ungated route into
 *    Spaces that bypasses the /api/sdk gateway;
 *  - xyne-spaces-app-tools: an agent's bot app token;
 *  - the platform-internal types in mcp/extra-connectors.ts.
 */
const PLATFORM_INTERNAL_TYPES = new Set<string>([
  "xyne-spaces",
  "xyne-spaces-app-tools",
  ...EXTRA_CONNECTORS.platformInternalTypes,
]);

const serverType = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
/** The viewer as Spaces knows them: its workspace-scoped user id and that workspace. */
const viewer = {
  spacesUserId: z.string().min(1).max(200),
  workspaceId: z.string().min(1).max(200).optional(),
};

const listBody = z.object(viewer).strict();
const toolsBody = z.object({ ...viewer, serverType }).strict();
const callBody = z
  .object({
    ...viewer,
    serverType,
    tool: z.string().min(1).max(200),
    params: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
const connectBody = z
  .object({
    ...viewer,
    serverType,
    returnTo: z.string().max(2048).optional(),
  })
  .strict();

type ConnectorRow = {
  id: string;
  type: string;
  name: string;
  description: string | null;
  enabled: boolean;
  isOauth: boolean;
  custom: { orgId: string; status: string } | null;
};

const connectorSelect = {
  id: true,
  type: true,
  name: true,
  description: true,
  enabled: true,
  isOauth: true,
  custom: { select: { orgId: true, status: true } },
} as const;

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? `${issue.path.join(".")}: ` : "";
    throw new HttpError(400, `${where}${issue?.message ?? "invalid body"}`, "validation_failed");
  }
  return parsed.data;
}

/**
 * The viewer's Claw user: the Spaces id resolved through its workspace identity, as requireAuth
 * does for a Spaces session, provisioning it (like a first sign-in) when there is none yet.
 */
async function clawUserFor(body: { spacesUserId: string; workspaceId?: string | undefined }): Promise<string> {
  const resolve = () => resolveClawUserIdForSpacesIdentity(body.spacesUserId, body.workspaceId ?? null);
  let id = await resolve();
  if (!id) {
    await ensureUserExists(body.spacesUserId, "artifact-apps", undefined, { signedInTo: body.workspaceId }).catch((err: unknown) => {
      log.warn(`[app-connectors] ensureUserExists(${body.spacesUserId}) failed: ${errMsg(err)}`);
    });
    id = await resolve();
  }
  if (!id) throw new HttpError(409, "No Claw account for this user", "not_connected");
  return id;
}

/** The rest of the request runs as the viewer Spaces names (their Claw user, provisioned if new). */
async function actAsViewer(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const { spacesUserId, workspaceId } = parse(z.object(viewer), req.body);
    const uid = await clawUserFor({ spacesUserId, workspaceId });
    enterAs(req, await userPrincipal(uid, undefined, [spacesUserId]), next);
  } catch (err) {
    next(err);
  }
}

/** The viewer's Claw user (actAsViewer). */
function viewerId(req: Request): string {
  const p = principalOf(req);
  if (p?.kind !== "user") throw new HttpError(409, "No Claw account for this user", "not_connected");
  return p.userId;
}

/** Not found, not visible, disabled and internal all read the same — 404. */
function connectorNotFound(type: string): HttpError {
  return new HttpError(404, `Connector "${type}" not found`, "not_found");
}

function authKind(row: ConnectorRow): "oauth" | "credentials" {
  return isOAuthConnector(row.type, row.isOauth) ? "oauth" : "credentials";
}

/** The connector row, iff this user may use it through an app. */
async function loadVisibleConnector(type: string, uid: string): Promise<ConnectorRow> {
  if (PLATFORM_INTERNAL_TYPES.has(type)) throw connectorNotFound(type);
  const row = await prisma.mcpServer.findUnique({ where: { type }, select: connectorSelect });
  if (!row || !isUsableInOrg(row, await userOrgId(uid))) throw connectorNotFound(type);
  return row;
}

/**
 * Everything /tools and /call need before touching the MCP server: a visible
 * connector, a runnable definition, and the viewer's own credential.
 */
async function resolveForCall(type: string, uid: string) {
  const row = await loadVisibleConnector(type, uid);
  const definition = await resolveConnectorDefinition(type, await userOrgId(uid));
  if (!definition) throw connectorNotFound(type);
  // No agent slug on purpose — see the file header.
  const effective: EffectiveCredentials | null = await loadEffectiveCredentials(uid, type);
  if (!effective) {
    throw new HttpError(409, `No usable ${row.name} connection for this user`, "not_connected");
  }
  return { row, definition, effective };
}

const APP_PROOF = { delegation: { feature: "app-connectors" as const } };

/** The viewer's connection's tools: a stored row through the data plane, an issued one here. */
async function listConnectorTools(uid: string, row: ConnectorRow, effective: EffectiveCredentials): Promise<Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>> {
  if (!effective.sealed) return (await listToolsForUser(uid, row.type, row.name, effective.credentials, undefined, { lane: "app" })).tools;
  return storedConnectionTools(
    uid,
    { sessionUserId: uid, serverType: row.type, sealed: effective.sealed, owner: effective.source === "global" ? "org" : "user", instance: effective.instance },
    APP_PROOF,
  );
}

/** Turn the data plane's refusal for lack of the viewer's delegation into the SDK's error. */
function delegationRefusal(err: unknown, row: ConnectorRow): HttpError | null {
  if (!(err instanceof DataPlaneError) || !err.reason || !/^(delegation-|device-|signature-)/.test(err.reason)) return null;
  return new HttpError(409, `Allow apps to use ${row.name} in its connector settings first`, "not_allowed");
}

/** A fingerprint of the credential the cache keys on: the sealed row's ciphertext, or the issued values. */
function credentialMark(effective: EffectiveCredentials): Record<string, unknown> {
  return effective.sealed ? { sealed: effective.sealed.ciphertext } : effective.credentials;
}

/**
 * Tool names per (user, connector, credential), so /call can refuse a name the
 * server doesn't advertise without a listTools round-trip on every call.
 *
 * Keyed on a hash of the resolved credential as well as the user: tools can
 * differ per credential, and a reconnect must not serve the old list. A miss on
 * the requested name refetches once before refusing, so a tool added upstream
 * shows up without waiting out the TTL. In-memory and bounded; the hash never
 * leaves the process.
 */
const TOOL_NAMES_TTL_MS = 60_000;
const TOOL_NAMES_MAX_ENTRIES = 1_000;
const toolNamesCache = new Map<string, { names: Set<string>; at: number }>();

function toolNamesKey(uid: string, type: string, credentials: Record<string, unknown>): string {
  const fingerprint = createHash("sha256").update(JSON.stringify(credentials)).digest("hex").slice(0, 16);
  return `${uid}:${type}:${fingerprint}`;
}

function rememberToolNames(key: string, tools: ReadonlyArray<{ name: string }>): Set<string> {
  const names = new Set(tools.map((t) => t.name));
  toolNamesCache.delete(key); // re-insert at the end: Map order is the eviction order
  toolNamesCache.set(key, { names, at: Date.now() });
  while (toolNamesCache.size > TOOL_NAMES_MAX_ENTRIES) {
    const oldest = toolNamesCache.keys().next().value;
    if (oldest === undefined) break;
    toolNamesCache.delete(oldest);
  }
  return names;
}

function cachedToolNames(key: string): Set<string> | null {
  const hit = toolNamesCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > TOOL_NAMES_TTL_MS) {
    toolNamesCache.delete(key);
    return null;
  }
  return hit.names;
}

/**
 * /connect runs a provider's authorize(), which for MCP-OAuth connectors does a
 * live dynamic client registration upstream. The browser route for the same
 * thing sits behind oauthLimiter; this is the S2S equivalent, keyed on the
 * viewer (the S2S caller is one IP for everyone) with the same budget.
 */
const connectLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  keyGenerator: (req) => {
    const uid = (req.body as { spacesUserId?: unknown } | undefined)?.spacesUserId;
    return typeof uid === "string" && uid ? `app-connect:${uid}` : "app-connect:anonymous";
  },
  handler: (_req, res) => {
    res.status(429).json({
      success: false,
      code: "rate_limited",
      error: "Too many sign-in attempts. Please wait a moment and try again.",
    });
  },
  standardHeaders: true,
  legacyHeaders: false,
});

export const appConnectorsInternalRouter = Router();

// POST /list { spacesUserId, workspaceId? } → { connectors: Connector[] }
const viewerGuard = { who: ["service:xyne-spaces"] } as const;

appConnectorsInternalRouter.post("/list", guard(viewerGuard), actAsViewer, asyncHandler(async (req: Request, res: Response) => {
  parse(listBody, req.body);
  const uid = viewerId(req);

  const rows = await prisma.mcpServer.findMany({ select: connectorSelect, orderBy: { name: "asc" } });
  const orgId = await userOrgId(uid);
  const visible = rows.filter((r) => !PLATFORM_INTERNAL_TYPES.has(r.type) && isUsableInOrg(r, orgId));
  // Same personal/org split GET /users/:userId/connections/availability serves.
  const availability = await availabilityForServerIds(uid, visible.map((r) => r.id));

  const connectors = visible.map((r) => {
    const personal = availability.personal.has(r.id);
    const org = availability.org.has(r.id);
    return {
      type: r.type,
      name: r.name,
      description: r.description ?? null,
      auth: authKind(r),
      connected: personal || org,
      // Personal wins: it is what loadEffectiveCredentials would pick.
      source: personal ? "personal" : org ? "org" : null,
    };
  });

  ok(res, { connectors });
}));

// POST /tools { spacesUserId, workspaceId?, serverType } → { tools: ConnectorTool[] }
appConnectorsInternalRouter.post("/tools", guard(viewerGuard), actAsViewer, asyncHandler(async (req: Request, res: Response) => {
  const parsed = parse(toolsBody, req.body);
  const body = { ...parsed, userId: viewerId(req) };
  const { row, definition, effective } = await resolveForCall(body.serverType, body.userId);

  let tools;
  try {
    tools = await listConnectorTools(body.userId, row, effective);
  } catch (err) {
    const refusal = delegationRefusal(err, row);
    if (refusal) throw refusal;
    log.error(`[app-connectors] list tools failed type=${body.serverType} user=${body.userId}: ${errMsg(err)}`);
    throw new HttpError(502, `${row.name} did not respond`, "upstream_failed");
  }

  rememberToolNames(toolNamesKey(body.userId, body.serverType, credentialMark(effective)), tools);

  ok(res, {
    tools: tools.map((t) => ({
      name: t.name,
      description: t.description || null,
      inputSchema: t.inputSchema ?? {},
      write: isWriteTool(definition, t.name),
    })),
  });
}));

// POST /call { spacesUserId, workspaceId?, serverType, tool, params? } → { content }
appConnectorsInternalRouter.post("/call", guard(viewerGuard), actAsViewer, asyncHandler(async (req: Request, res: Response) => {
  const parsed = parse(callBody, req.body);
  const body = { ...parsed, userId: viewerId(req) };
  const { row, definition, effective } = await resolveForCall(body.serverType, body.userId);

  // Mirrors the write-tool check in routes/mcp.ts (/mcp/call); callTool does
  // not enforce it, and an app has no approval card to route the write to.
  if (isWriteTool(definition, body.tool)) {
    throw new HttpError(403, `"${body.tool}" is a write tool; apps can only call read tools`, "write_tool");
  }

  try {
    // Only a tool the server actually advertises may be invoked, so an app
    // cannot probe for unlisted/hidden names. Cached (see toolNamesCache); a
    // miss refetches once so a newly added tool isn't refused for a minute.
    const namesKey = toolNamesKey(body.userId, body.serverType, credentialMark(effective));
    let names = cachedToolNames(namesKey);
    if (!names?.has(body.tool)) {
      names = rememberToolNames(namesKey, await listConnectorTools(body.userId, row, effective));
    }
    if (!names.has(body.tool)) {
      if (effective.sealed) {
        throw new HttpError(403, `"${body.tool}" is not allowed for apps on this ${row.name} connection`, "not_allowed");
      }
      throw new HttpError(400, `${row.name} has no tool "${body.tool}"`, "validation_failed");
    }

    // A stored row runs at the data plane under the viewer's delegation (as the viewer, no agent).
    const result = effective.sealed
      ? (await runApprovedMcpWrite({
          ownerUserId: body.userId,
          actorUserId: body.userId,
          serverType: body.serverType,
          tool: body.tool,
          params: body.params ?? {},
          proof: APP_PROOF,
        })).result
      : await callTool(body.userId, body.serverType, effective.credentials, body.tool, body.params ?? {}, undefined, "app");
    log.info(`[app-connectors] called type=${body.serverType} tool=${body.tool} user=${body.userId}`);
    ok(res, { content: result.content });
  } catch (err) {
    if (err instanceof HttpError) throw err;
    if (err instanceof NoConnectionError) throw new HttpError(409, `No usable ${row.name} connection for this user`, "not_connected");
    const refusal = delegationRefusal(err, row);
    if (refusal) throw refusal;
    // The raw error can carry connector internals; keep it in the log only
    // (same stance as lib/approved-write.ts).
    log.error(`[app-connectors] call failed type=${body.serverType} tool=${body.tool} user=${body.userId}: ${errMsg(err)}`);
    throw new HttpError(502, `${body.tool} failed to run`, "upstream_failed");
  }
}));

// POST /connect { spacesUserId, workspaceId?, serverType, returnTo? } → ConnectResult
appConnectorsInternalRouter.post("/connect", connectLimiter, guard(viewerGuard), actAsViewer, asyncHandler(async (req: Request, res: Response) => {
  const parsed = parse(connectBody, req.body);
  const body = { ...parsed, userId: viewerId(req) };
  const row = await loadVisibleConnector(body.serverType, body.userId);

  // Same function the connector's POST /users/:userId/oauth/<type>/authorize
  // route runs, returnTo validation included (lib/oauth-return.ts).
  const authorize = authKind(row) === "oauth" ? getOAuthProvider(row.type)?.authorize : undefined;
  if (authorize) {
    let authUrl: string;
    try {
      authUrl = await authorize(body.userId, { returnTo: body.returnTo });
    } catch (err) {
      log.error(`[app-connectors] authorize failed type=${row.type} user=${body.userId}: ${errMsg(err)}`);
      throw new HttpError(502, `Could not start the ${row.name} sign-in`, "upstream_failed");
    }
    ok(res, { kind: "oauth", authUrl });
    return;
  }

  // Credential-form connectors (and admin-declared OAuth ones with no provider
  // registered here) are set up on the connector's settings page. That page is
  // the Spaces dashboard's, whose workspace-scoped URL only Spaces can build,
  // so the caller fills it in. Apps never collect secrets themselves.
  ok(res, { kind: "manual", settingsUrl: null });
}));
