/**
 * Tools Claw adds to a connector on top of its upstream MCP server (Bitbucket PR
 * helpers, GitHub uploads and insights, Grafana queries, Slack
 * channel lookup): their listings and which calls are theirs. claw-auth
 * lists them and decides each call; the MCP service runs them in the
 * `connector-tools-server` builtin server with the connection's credentials
 * (handlers in xyne-claw-mcp-common connector-tools/). Only for built-in connectors:
 * these tools go to the address in the credentials, and an org's own connector goes
 * nowhere but its approved one (the data plane refuses them for it).
 */
import type { Citation } from "../../types/citation.js";
import { BITBUCKET_CUSTOM_TOOLS } from "./bitbucket.js";
import { GITHUB_CUSTOM_TOOLS } from "./github.js";
import { GITHUB_INSIGHTS_TOOLS, isGithubInsightsTool } from "./github-insights.js";
import { GRAFANA_CUSTOM_TOOLS } from "./grafana.js";
import { SLACK_CUSTOM_TOOLS } from "./slack-tools.js";
import type { ConnectorToolInfo } from "./types.js";

/** The builtin server that runs these tools (`xyne-mcp-server connector-tools-server`). */
export const CONNECTOR_TOOLS_SERVER = "connector-tools-server";

/** Launch env: the connector type and its credentials (JSON). */
export const CONNECTOR_TYPE_ENV = "CONNECTOR_TYPE";
export const CONNECTOR_CREDENTIALS_ENV = "CONNECTOR_CREDENTIALS";

export interface ConnectorToolResult {
  content: string;
  citations?: Citation[];
}

const BITBUCKET_TOOLS = new Set(BITBUCKET_CUSTOM_TOOLS.map((t) => t.name));

/** Grafana-family connector types: the static `grafana` one and admin-defined `grafana-*` ones. */
export function isGrafanaFamilyType(serverType: string): boolean {
  return serverType === "grafana" || serverType.startsWith("grafana-");
}

/** True when `tool` on `serverType` is one of these tools rather than the upstream server's. */
export function isConnectorTool(serverType: string, tool: string): boolean {
  if (serverType === "bitbucket") return BITBUCKET_TOOLS.has(tool);
  if (serverType === "github") return tool === "upload-pr-attachment" || isGithubInsightsTool(tool);
  if (serverType === "slack") return tool === "slack_find_channel";
  return serverType === "grafana" && tool.startsWith("grafana-");
}

/** The tools a connector type gets from here. */
export function connectorToolsFor(serverType: string): readonly ConnectorToolInfo[] {
  if (serverType === "bitbucket") return BITBUCKET_CUSTOM_TOOLS;
  if (serverType === "github") return [...GITHUB_CUSTOM_TOOLS, ...GITHUB_INSIGHTS_TOOLS];
  if (serverType === "slack") return SLACK_CUSTOM_TOOLS;
  return serverType === "grafana" ? GRAFANA_CUSTOM_TOOLS : [];
}
