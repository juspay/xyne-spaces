/**
 * The Spaces MCP servers' tools (xyne-spaces, xyne-dashboard, xyne-spaces-app-tools): listing and
 * calls, the same whether a stdio server runs them (xyne-claw-mcp-service servers/*) or the MCP
 * service runs them in its own process under the data plane's call record. They only reach the
 * Spaces API and the host relay. The connection comes from the call's environment (call-env.ts):
 * process.env for a stdio server, the adapter's launch env for an in-process call.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { callEnv, withCallEnv } from "../call-env.js";
import type { LaunchSpec, SpacesCall, SpacesNeeds } from "../protocol.js";
import { applySpacesCallAuth } from "../spaces-call-auth.js";
import { runWithSpacesRecord } from "../xyne-spaces-client.js";
import { appToolsList, callAppTool } from "./app-tools.js";
import { tools as dashboardTools } from "./xyne-dashboard-tools.js";
import { tools as spacesTools } from "./xyne-spaces-tools.js";

export type SpacesServerName = "xyne-spaces-server" | "xyne-dashboard-server" | "xyne-spaces-app-tools-server";

/** Connector type → its Spaces server. The MCP service runs these in-process. */
export const SPACES_SERVERS: Readonly<Record<string, SpacesServerName>> = {
  "xyne-spaces": "xyne-spaces-server",
  "xyne-dashboard": "xyne-dashboard-server",
  "xyne-spaces-app-tools": "xyne-spaces-app-tools-server",
};

export interface SpacesToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const describe = (t: { name: string; description: string; inputSchema: unknown }): SpacesToolDescriptor => ({
  name: t.name,
  description: t.description,
  inputSchema: t.inputSchema as Record<string, unknown>,
});

/** The server's tools. xyne-spaces lists every tool in both modes (see callSpacesServerTool). */
export function listSpacesServerTools(server: SpacesServerName): SpacesToolDescriptor[] {
  switch (server) {
    case "xyne-spaces-server":
      return spacesTools.map(describe);
    case "xyne-dashboard-server":
      return dashboardTools.map(describe);
    case "xyne-spaces-app-tools-server":
      return appToolsList();
  }
}

const unknownTool = (name: string): CallToolResult => ({ content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true });

/** Run one tool of the server with the call's environment. */
export async function callSpacesServerTool(server: SpacesServerName, name: string, args: Record<string, unknown> | undefined): Promise<CallToolResult> {
  const userId = callEnv("XYNE_USER_ID") ?? "";
  switch (server) {
    case "xyne-spaces-server": {
      // "app": the run is an agent's app user (app token; prefer a tool's dedicated
      // /api/apps/* implementation). "user": the run's agent acting for its user.
      const authMode: "user" | "app" = callEnv("XYNE_SPACES_AUTH_MODE") === "app" ? "app" : "user";
      const tool = spacesTools.find((t) => t.name === name);
      if (!tool) return unknownTool(name);
      if (authMode === "app" && tool.appHandler) return tool.appHandler(args ?? {}, { userId, authMode });
      return tool.handler(args ?? {}, { userId, authMode });
    }
    case "xyne-dashboard-server": {
      const tool = dashboardTools.find((t) => t.name === name);
      return tool ? tool.handler(args ?? {}, { userId }) : unknownTool(name);
    }
    case "xyne-spaces-app-tools-server":
      return callAppTool(name, args);
  }
}

/** Identity and credentials a call must never take from the host process's own environment. */
const CALL_IDENTITY = [
  "XYNE_SPACES_TOKEN",
  "XYNE_SPACES_AGENT_TOKEN",
  "XYNE_SPACES_CLAW_USER_TOKEN",
  "XYNE_SPACES_SESSION_ID",
  "XYNE_SPACES_APP_TOKEN",
  "XYNE_SPACES_WORKSPACE_ID",
  "XYNE_SPACES_AUTH_MODE",
  "XYNE_SPACES_HOST_TOKEN",
  "XYNE_USER_ID",
] as const;

/**
 * The call's environment: the adapter's launch env, per-call Spaces auth on top. The Spaces origin is
 * always this service's own (blank fails closed), never the dispatch's: an origin the dispatch chose
 * could answer with stolen tokens that the call record then opens.
 */
function callEnvOf(launch: LaunchSpec, meta?: Record<string, unknown>): Record<string, string> {
  if (launch.transport !== "stdio") throw new Error("Spaces servers launch over stdio");
  const env: Record<string, string> = Object.fromEntries(CALL_IDENTITY.map((k) => [k, ""]));
  Object.assign(env, launch.env);
  applySpacesCallAuth(meta, env);
  const origin = process.env["SPACES_BACKEND_URL"] ?? "";
  env["XYNE_SPACES_URL"] = origin;
  env["SPACES_BACKEND_URL"] = origin;
  return env;
}

function serverOf(serverType: string): SpacesServerName {
  const server = SPACES_SERVERS[serverType];
  if (!server) throw new Error(`${serverType} is not a Spaces server`);
  return server;
}

/** The tools of a Spaces connector type, listed in-process with its launch env. */
export function listSpacesTools(serverType: string, launch: LaunchSpec): SpacesToolDescriptor[] {
  return withCallEnv(callEnvOf(launch), () => listSpacesServerTools(serverOf(serverType)));
}

/**
 * One round of a Spaces tool call, in-process under the data plane's call record: the raw MCP result,
 * or what the next round needs. Throws when the replay diverged after a write.
 */
export function callSpacesTool(
  serverType: string,
  launch: LaunchSpec,
  tool: string,
  args: Record<string, unknown>,
  meta: Record<string, unknown> | undefined,
  spaces: SpacesCall,
): Promise<{ result: CallToolResult } | { needs: SpacesNeeds }> {
  const server = serverOf(serverType);
  return withCallEnv(callEnvOf(launch, meta), () => runWithSpacesRecord(spaces, () => callSpacesServerTool(server, tool, args)));
}
