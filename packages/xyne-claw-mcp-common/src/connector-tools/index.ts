/**
 * Runs the tools Claw adds to a connector (listings and which calls are theirs:
 * xyne-claw-shared/mcp/connector-tools/index), in the MCP service's
 * `connector-tools-server` builtin server with the connection's credentials.
 */
import { errMsg } from "xyne-claw-shared/mcp/errors";
import { isGithubInsightsTool } from "xyne-claw-shared/mcp/connector-tools/github-insights";
import { isGrafanaFamilyType, type ConnectorToolResult } from "xyne-claw-shared/mcp/connector-tools/index";
import { handleGetPrComments, handleGetPrTemplate, handleListPullRequests, handleUploadPrScreenshot } from "./bitbucket.js";
import { handleUploadPrAttachment } from "./github.js";
import { handleGithubInsightsTool } from "./github-insights.js";
import { handleGrafanaListMetrics, handleGrafanaQueryDatabase, handleGrafanaQueryLogs, handleGrafanaQueryMetrics } from "./grafana.js";
import { handleRunMonitor } from "./postman.js";
import { handleSlackFindChannel } from "./slack-tools.js";

/** Run one of these tools against the connection's credentials; `hide` takes their values out of an error that comes back as text. */
export async function runConnectorTool(
  serverType: string,
  tool: string,
  credentials: Record<string, unknown>,
  params: Record<string, unknown>,
  hide: (text: string) => string,
): Promise<ConnectorToolResult> {
  if (serverType === "bitbucket") {
    if (tool === "upload-pr-screenshot") return handleUploadPrScreenshot(credentials, params);
    if (tool === "get-pr-comments") return handleGetPrComments(credentials, params);
    if (tool === "list-pull-requests") return handleListPullRequests(credentials, params);
    if (tool === "get-pr-template") return handleGetPrTemplate(credentials, params);
  }
  // GitHub: proof-of-test media → the user-attachments CDN; growth and audience
  // insights the upstream github server doesn't have. All against the PAT.
  if (serverType === "github" && tool === "upload-pr-attachment") return handleUploadPrAttachment(credentials, params);
  if (serverType === "github" && isGithubInsightsTool(tool)) return handleGithubInsightsTool(tool, credentials, params);
  // Postman: an on-demand monitor run against the Postman API.
  if (serverType === "postman" && tool === "runMonitor") return { content: await handleRunMonitor(credentials, params) };
  // Slack: private-aware, paginated channel resolver (name → ID).
  if (serverType === "slack" && tool === "slack_find_channel") return { content: await handleSlackFindChannel(credentials, params) };
  if (isGrafanaFamilyType(serverType) && tool.startsWith("grafana-")) return runGrafanaTool(tool, credentials, params, hide);
  throw new Error(`Unknown connector tool ${serverType}/${tool}`);
}

/**
 * Grafana tools for any grafana-family connector. The static connector stores
 * {url, token}; others may name the base URL and service-account token
 * differently, so common aliases are mapped. A failed query comes back as text
 * ("Error: …", without the credentials' values) for the model, not as a failed call.
 */
async function runGrafanaTool(tool: string, credentials: Record<string, unknown>, params: Record<string, unknown>, hide: (text: string) => string): Promise<ConnectorToolResult> {
  const creds: Record<string, unknown> = {
    ...credentials,
    url: credentials["url"] ?? credentials["baseUrl"] ?? credentials["grafanaUrl"],
    token: credentials["token"] ?? credentials["apiKey"] ?? credentials["serviceAccountToken"] ?? credentials["serviceAccount"],
  };
  // query-* handlers return { content, citations }; list-metrics returns a bare string.
  const unwrap = (r: string | ConnectorToolResult): ConnectorToolResult =>
    typeof r === "string" ? { content: r } : { content: r.content, ...(r.citations?.length ? { citations: r.citations } : {}) };
  try {
    switch (tool) {
      case "grafana-query-logs":
        return unwrap(await handleGrafanaQueryLogs(creds, params));
      case "grafana-list-metrics":
        return unwrap(await handleGrafanaListMetrics(creds, params));
      case "grafana-query-metrics":
        return unwrap(await handleGrafanaQueryMetrics(creds, params));
      case "grafana-query-database":
        return unwrap(await handleGrafanaQueryDatabase(creds, params));
      default:
        return { content: `Unknown grafana tool: ${tool}` };
    }
  } catch (err) {
    return { content: `Error: ${hide(errMsg(err))}` };
  }
}
