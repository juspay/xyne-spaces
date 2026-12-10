/**
 * The Spaces servers (xyne-spaces, xyne-dashboard, xyne-spaces-app-tools) run here, in-process,
 * not in the MCP service. Their credentials are agent and bot tokens claw-auth issues for each
 * call (never stored), they reach only the Spaces API, and on a run's call Spaces encrypts its
 * fields to the data plane (spaces-transit-lane), so claw-auth relays ciphertext. Here they also
 * get the Spaces directory (workspace and @mention lookups) and runtime signing, which need
 * claw-auth's key.
 *
 * Each call runs with the environment the adapter would have given the server's process
 * (call-env.ts), so the same tool code serves both.
 */
import { withCallEnv } from "xyne-claw-shared/mcp/call-env";
import type { LaunchSpec } from "xyne-claw-shared/mcp/protocol";
import { applySpacesCallAuth } from "xyne-claw-shared/mcp/spaces-call-auth";
import { setMcpServersHost } from "xyne-claw-shared/mcp/spaces-tools/host";
import { callSpacesServerTool, listSpacesServerTools, SPACES_SERVERS, type SpacesToolDescriptor } from "xyne-claw-shared/mcp/spaces-tools/servers";
import { CONFIG } from "../config.js";
import { sealClawUserEnvelope } from "../lib/data-plane.js";
import { runtimeAuthHeaders, serviceCallsConfigured } from "../lib/internal-call.js";
import { getWorkspaceIdForUser } from "../lib/spaces-db.js";
import { canvasOp } from "../routes/canvas-internal.js";

setMcpServersHost({
  getWorkspaceIdForUser: (userId, caller, requested) => getWorkspaceIdForUser(userId, (caller ?? "mcp-runner") as never, requested ?? null),
  runtimeAuthHeaders: (method, url) => (serviceCallsConfigured() ? runtimeAuthHeaders(method, url) : null),
  canvas: canvasOp,
  // Calls to Spaces as the run's user are sealed by the data plane, which alone holds the key.
  ...(CONFIG.clawDataPlaneUrl ? { sealClawUserEnvelope: (jwt: string, payload?: unknown) => sealClawUserEnvelope(jwt, payload) } : {}),
});

/** Identity and credentials a call must never take from claw-auth's own environment. */
const CALL_IDENTITY = [
  "XYNE_SPACES_TOKEN",
  "XYNE_SPACES_AGENT_TOKEN",
  "XYNE_SPACES_CLAW_USER_TOKEN",
  "XYNE_SPACES_SESSION_ID",
  "XYNE_SPACES_APP_TOKEN",
  "XYNE_SPACES_WORKSPACE_ID",
  "XYNE_SPACES_AUTH_MODE",
  "XYNE_USER_ID",
] as const;

/** True for the connector types claw-auth runs in-process. */
export function runsInProcess(serverType: string): boolean {
  return Object.hasOwn(SPACES_SERVERS, serverType);
}

/** The call's environment: the adapter's launch env, per-call Spaces auth on top. */
function callEnvOf(launch: LaunchSpec, meta?: Record<string, unknown>): Record<string, string> {
  if (launch.transport !== "stdio") throw new Error("Spaces servers launch over stdio");
  const env: Record<string, string> = Object.fromEntries(CALL_IDENTITY.map((k) => [k, ""]));
  Object.assign(env, launch.env);
  applySpacesCallAuth(meta, env);
  return env;
}

function serverOf(serverType: string) {
  const server = SPACES_SERVERS[serverType];
  if (!server) throw new Error(`${serverType} does not run in-process`);
  return server;
}

export function listSpacesToolsInProcess(serverType: string, launch: LaunchSpec): SpacesToolDescriptor[] {
  return withCallEnv(callEnvOf(launch), () => listSpacesServerTools(serverOf(serverType)));
}

/** One tool call, as the server's process would have answered it (raw MCP result). */
export function callSpacesToolInProcess(
  serverType: string,
  launch: LaunchSpec,
  tool: string,
  args: Record<string, unknown>,
  meta?: Record<string, unknown>,
): ReturnType<typeof callSpacesServerTool> {
  return withCallEnv(callEnvOf(launch, meta), () => callSpacesServerTool(serverOf(serverType), tool, args));
}
