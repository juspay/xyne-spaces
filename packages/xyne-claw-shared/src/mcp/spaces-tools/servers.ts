/**
 * The Spaces MCP servers' tools (xyne-spaces, xyne-dashboard, xyne-spaces-app-tools): listing and
 * calls, the same whether a stdio server runs them (xyne-claw-mcp-service servers/*) or claw-auth
 * runs them in-process. They only reach the Spaces API. The connection comes from the call's
 * environment (call-env.ts): process.env for a stdio server, the adapter's launch env for an
 * in-process call.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { callEnv } from "../call-env.js";
import { appToolsList, callAppTool } from "./app-tools.js";
import { tools as dashboardTools } from "./xyne-dashboard-tools.js";
import { tools as spacesTools } from "./xyne-spaces-tools.js";

export type SpacesServerName = "xyne-spaces-server" | "xyne-dashboard-server" | "xyne-spaces-app-tools-server";

/** Connector type → its Spaces server. claw-auth runs these in-process. */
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
