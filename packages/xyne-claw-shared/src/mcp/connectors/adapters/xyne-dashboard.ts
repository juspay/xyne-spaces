import { BUILTIN_SERVER_CMD } from "../../protocol.js";
import type { StdioMcpAdapter } from "../types.js";

/**
 * Dedicated MCP server for the dashboard-ai agent's dynamic-dashboard tools.
 * Separate from xyne-spaces ON PURPOSE: the tools are pinned to dashboard-ai
 * via its AgentMcpConnection row, so they never leak into other agents'
 * palettes (or the spaces subagent). Credentials are synthesized from the
 * user's live Spaces session — see the xyne-dashboard branch in
 * lib/credentials-loader.ts and mcp/runner.ts.
 */
export const xyneDashboardAdapter: StdioMcpAdapter = {
  transport: "stdio",
  type: "xyne-dashboard",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  readTools: [
    "list_schema",
    "get_table_schema",
    "run_query",
    "set_dashboard_meta",
    "add_component",
    "update_component",
    "remove_component",
    "suggest_components",
    "drill_result",
  ],
  // suggest_components is handled locally in the server (no Spaces round-trip),
  // so the penny-drop works without a real data source in scope.
  healthCheck: {
    name: "suggest_components",
    params: { message: "health check", suggestions: [{ label: "ok", prompt: "ok" }] },
  },
  // Dashboard edits are autonomous by design — the user watches tiles appear
  // live in the editor and every plan is server-validated before persisting.
  writeTools: [],
  credentialFields: [
    { name: "url", label: "Xyne Spaces URL", type: "text", placeholder: "https://app.example.org" },
    { name: "token", label: "Session token", type: "password", placeholder: "" },
  ],
  buildCommand(credentials) {
    const url = String(credentials["url"] ?? "").replace(/\/+$/, "");
    return {
      cmd: BUILTIN_SERVER_CMD,
      args: ["xyne-dashboard-server"],
      env: {
        XYNE_SPACES_URL: url,
        // Agent token (the run's agent acting for its user) is the only credential when present.
        XYNE_SPACES_AGENT_TOKEN: String(credentials["agentToken"] ?? ""),
        XYNE_SPACES_TOKEN: credentials["agentToken"] ? "" : String(credentials["token"] ?? ""),
        XYNE_SPACES_SESSION_ID: credentials["agentToken"] ? "" : String(credentials["sessionId"] ?? ""),
        XYNE_SPACES_WORKSPACE_ID: String(credentials["workspaceId"] ?? ""),
        XYNE_USER_ID: String(credentials["userId"] ?? ""),
      },
    };
  },
};
