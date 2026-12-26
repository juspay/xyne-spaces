/**
 * What claw-auth still does with a stored MCP connection, relayed to the data plane
 * (lib/data-plane.ts): an approved write, a health check or tool list on the connections
 * screens, an artifact app's call. claw-auth resolves which row (credentials-loader.ts, by
 * handle), builds the dispatch, and passes the person's proof through; the data plane opens the
 * row. A connector the deployment configures has no credentials in its row: its health check and
 * list run here on the deployment's settings (lib/deployment-connectors.ts). A Spaces write runs at the data plane as the approver (mcp/runner.ts callTool).
 */
import { canonicalJson } from "xyne-claw-shared/mcp/canonical-json";
import { isConnectorTool } from "xyne-claw-shared/mcp/connector-tools/index";
import { ToolResultError } from "xyne-claw-shared/mcp/shape";
import { prisma } from "../db.js";
import { resolveConnectorDefinitionForUser } from "../mcp/connector-definitions.js";
import { EXTRA_CONNECTORS } from "../mcp/extra-connectors.js";
import { callTool, listToolsForUser, prepareDispatch } from "../mcp/runner.js";
import type { McpCallResult } from "../mcp/types.js";
import { loadEffectiveCredentials, type EffectiveCredentials } from "./credentials-loader.js";
import {
  connectionActor,
  connectionHealth,
  connectionTools,
  DataPlaneError,
  executeApproved,
  type ConnectionHealth,
  type ConnectionOwner,
  type ConnectionProof,
  type ConnectionTarget,
  type DataPlaneToolDescriptor,
} from "./data-plane.js";
import { notConfiguredMessage } from "./deployment-connectors.js";
import { errMsg } from "./errors.js";
import type { SealedMcpCredential } from "./mcp-credential-vault.js";

/**
 * Header carrying the browser's device signature for a health check or tool list on a
 * connection (devices.rs `connection` op: `{ server, owner, action }`).
 */
export const DEVICE_SIGNATURE_HEADER = "x-claw-device-signature";

/** The device signature a request carries in DEVICE_SIGNATURE_HEADER, if any. */
export function deviceSignatureOf(headers: Record<string, string | string[] | undefined>): string | undefined {
  const raw = headers[DEVICE_SIGNATURE_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value?.trim() || undefined;
}

/** The org of the agent behind a Spaces app (the org a card's agent and subagent resolve in). */
export async function agentOrgIdForSpacesApp(spacesAppId: string | undefined): Promise<string | undefined> {
  if (!spacesAppId) return undefined;
  return (await prisma.agent.findUnique({ where: { spacesAppId }, select: { orgId: true } }))?.orgId ?? undefined;
}

/**
 * The connector and session the data plane starts a stored row with: the same session a run's
 * call for `sessionUserId` (and `agentSlug`/`instance`) uses.
 */
export async function connectionTarget(
  sessionUserId: string,
  serverType: string,
  sealed: SealedMcpCredential,
  agentSlug?: string,
  instance?: string,
): Promise<ConnectionTarget> {
  const dispatch = await prepareDispatch(sessionUserId, serverType, { credentials: {}, sealed }, "", {}, agentSlug, instance, {});
  return { connector: dispatch.connector, session: dispatch.session };
}

/** No connection for the write: none resolved, or a row nothing may use. */
export class NoConnectionError extends Error {}

/** A stored connection's write needs the person's proof (their device signature), and none came. */
export class DeviceSignatureRequiredError extends Error {
  readonly reason = "device-signature-required";
  constructor() {
    super("device-signature-required");
  }
}

export interface ApprovedMcpWrite {
  /** Whose connection resolves (the user the write was queued for). */
  ownerUserId: string;
  /** Who approved: the scope token's owner, whose device signed or whose delegation is used. */
  actorUserId: string;
  serverType: string;
  tool: string;
  params: Record<string, unknown>;
  agentSlug?: string | undefined;
  agentOrgId?: string | undefined;
  subagentId?: string | undefined;
  /** Required for a stored connection (DeviceSignatureRequiredError without it); unused for an issued one. */
  proof: ConnectionProof | undefined;
  /** What the person's tool signature names (data-plane executeApproved). */
  claims?: { conversation?: string | undefined; agent?: string | undefined; subagent?: string | undefined } | undefined;
  /** Where the approver's Claw user token is kept (rememberRunClawUserToken): the write then runs as them. */
  runId?: string | undefined;
}

/**
 * Run a write a person approved on the identity /mcp/call resolved when it queued it (the
 * subagent pin, the agent, the user, the org). A stored row runs at the data plane under the
 * person's proof; an issued credential goes through callTool. Throws NoConnectionError when nothing
 * resolves, DeviceSignatureRequiredError with no proof for a stored row, and the tool's error
 * otherwise.
 */
export async function runApprovedMcpWrite(write: ApprovedMcpWrite): Promise<{ result: McpCallResult; effective: EffectiveCredentials }> {
  const effective = await loadEffectiveCredentials(write.ownerUserId, write.serverType, write.agentSlug, undefined, write.agentOrgId, write.subagentId);
  if (!effective) throw new NoConnectionError(`No ${write.serverType} connection for this user.`);
  if (!effective.sealed) {
    const result = await callTool(write.ownerUserId, write.serverType, effective.credentials, write.tool, write.params, write.agentSlug, undefined, effective.instance, write.runId, write.agentOrgId);
    return { result, effective };
  }
  if (!write.proof) throw new DeviceSignatureRequiredError();
  const dispatch = await prepareDispatch(
    write.ownerUserId,
    write.serverType,
    { credentials: {}, sealed: effective.sealed },
    write.tool,
    write.params,
    write.agentSlug,
    effective.instance,
    {},
    // Claw's own tools for the connector run in their own server, as in a run (routes/mcp.ts).
    { connectorTools: isConnectorTool(write.serverType, write.tool) },
  );
  // The agent the write is for, whose grants a connection that isn't the person's own needs
  // (data plane grants.rs); in the connection's org when the caller had none, as the loader falls
  // back. The person's own connection needs none.
  const agentId =
    effective.source !== "user"
      ? ((await (await import("../surfaces/spaces/user-auth.js")).clawAgentIdForSlug(write.agentSlug, write.agentOrgId ?? effective.sealed.scope.org)) ?? undefined)
      : undefined;
  const reply = await executeApproved({
    actor: { ...(await connectionActor(write.actorUserId)), agentId },
    credential: effective.sealed.scope,
    dispatch,
    argsJson: canonicalJson(write.params),
    proof: write.proof,
    ...write.claims,
  });
  // The tool failed the call (its result's isError): the same error an issued credential's
  // call throws (mcp/runner.ts), so callers render it like any tool error.
  if (reply.isError) throw new ToolResultError(reply.content || `${write.tool} failed`);
  const result: McpCallResult = reply.citations?.length
    ? { content: reply.content, citations: reply.citations as NonNullable<McpCallResult["citations"]> }
    : { content: reply.content };
  return { result, effective };
}

/** One stored connection's row, for a list or health check on the connections screens. */
export interface StoredConnection {
  /** The session the row runs in (sessionUserId, agent slug, instance). */
  sessionUserId: string;
  serverType: string;
  sealed: SealedMcpCredential;
  owner: ConnectionOwner;
  agentSlug?: string | undefined;
  instance?: string | undefined;
}

/** The deployment's credentials for the row's connector in the row's org (EXTRA_CONNECTORS.envCredentials). */
const deploymentCredentials = (conn: StoredConnection) => EXTRA_CONNECTORS.envCredentials(conn.serverType, conn.sealed.scope.org);

/** As the person asking: a row's own session id (`agent:<id>:<instance>`) names no user. */
function issuedTools(actorUserId: string, conn: StoredConnection, credentials: Record<string, unknown>) {
  return listToolsForUser(actorUserId, conn.serverType, conn.serverType, credentials, conn.agentSlug, { fresh: true });
}

async function issuedHealth(actorUserId: string, conn: StoredConnection, credentials: Record<string, unknown>, check: { name: string; params: Record<string, unknown> }): Promise<ConnectionHealth> {
  const started = Date.now();
  const answer = (healthy: boolean, message: string) => ({ healthy, message, latencyMs: Date.now() - started });
  try {
    if (check.name === "__list_tools__") {
      const { tools } = await issuedTools(actorUserId, conn, credentials);
      return tools.length > 0 ? answer(true, "ok") : answer(false, "it has no tools");
    }
    await callTool(actorUserId, conn.serverType, credentials, check.name, check.params, conn.agentSlug);
    return answer(true, "ok");
  } catch (err) {
    return answer(false, errMsg(err));
  }
}

/** A stored connection's health, under the person's device signature for `{ server, owner, action: "health" }`. */
export async function storedConnectionHealth(actorUserId: string, conn: StoredConnection, proof: ConnectionProof): Promise<ConnectionHealth> {
  const definition = await resolveConnectorDefinitionForUser(conn.serverType, actorUserId);
  if (!definition) return { healthy: false, message: `No adapter for: ${conn.serverType}`, latencyMs: 0 };
  const { name, params } = definition.healthCheck;
  const env = deploymentCredentials(conn);
  if (env === null) return { healthy: false, message: notConfiguredMessage(conn.serverType), latencyMs: 0 };
  if (env) return issuedHealth(actorUserId, conn, env.credentials, definition.healthCheck);
  return connectionHealth({
    actor: await connectionActor(actorUserId),
    credential: conn.sealed.scope,
    ...(await connectionTarget(conn.sessionUserId, conn.serverType, conn.sealed, conn.agentSlug, conn.instance)),
    owner: conn.owner,
    proof,
    // "__list_tools__": healthy when the server lists tools.
    healthTool: name === "__list_tools__" ? undefined : { name, params },
  });
}

/** A stored connection's tools, under the person's signature for `{ action: "list" }` or their app-connectors delegation. */
export async function storedConnectionTools(actorUserId: string, conn: StoredConnection, proof: ConnectionProof): Promise<DataPlaneToolDescriptor[]> {
  const env = deploymentCredentials(conn);
  if (env === null) throw new DataPlaneError(400, notConfiguredMessage(conn.serverType), notConfiguredMessage(conn.serverType));
  if (env) return (await issuedTools(actorUserId, conn, env.credentials)).tools;
  return connectionTools({
    actor: await connectionActor(actorUserId),
    credential: conn.sealed.scope,
    ...(await connectionTarget(conn.sessionUserId, conn.serverType, conn.sealed, conn.agentSlug, conn.instance)),
    owner: conn.owner,
    proof,
  });
}
