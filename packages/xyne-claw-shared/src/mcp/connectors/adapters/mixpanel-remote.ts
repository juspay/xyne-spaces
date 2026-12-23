import type { HttpMcpAdapter } from "../types.js";

/**
 * Mixpanel hosted MCP (US region) — Streamable HTTP at https://mcp.mixpanel.com/mcp.
 * Auth: OAuth 2.1 with DCR + PKCE (public client); handled by
 * the data plane (its plane/oauth.rs), which seals { clientId, accessToken,
 * refreshToken, expires }. The service-account `mixpanel` connector (stdio
 * `@mercuryml/mcp-mixpanel`) stays as-is alongside this one.
 *
 * OAuth discovery: https://mcp.mixpanel.com/.well-known/oauth-authorization-server
 *   authorization_endpoint:  https://mixpanel.com/oauth/authorize
 *   token_endpoint:          https://mixpanel.com/oauth/token/
 *   registration_endpoint:   https://mixpanel.com/oauth/mcp/register/
 *   token_endpoint_auth:     none | client_secret_basic | client_secret_post
 *   PKCE:                    S256
 *
 * EU (mcp-eu.mixpanel.com) and IN (mcp-in.mixpanel.com) orgs have their own
 * endpoints and are not covered by this connector. An org admin must enable
 * MCP in Mixpanel (Settings → Org → Overview) before users can connect.
 */
export const mixpanelRemoteAdapter: HttpMcpAdapter = {
  transport: "http",
  type: "mixpanel-remote",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  // From the vendor's published tool list (the hosted server lists tools only with credentials).
  readTools: [
    "Run-Query",
    "Get-Query-Schema",
    "Get-Report",
    "Display-Query",
    "List-Dashboards",
    "Get-Dashboard",
    "Get-Business-Context",
    "Get-Projects",
    "List-Organizations",
    "Get-Events",
    "List-Properties",
    "Get-Property-Values",
    "Search-Entities",
    "Get-Issues",
    "Get-Lexicon-URL",
    "Find-Duplicate-Groups",
    "Get-Tracking-Plan",
    "List-Tracking-Plans",
    "Get-Custom-Property",
    "Get-Cohort",
    "List-Cohorts",
    "Describe-Cohort-Schema",
    "Get-Lookup-Table",
    "Get-Metric",
    "List-Metrics",
    "Get-User-Replays-Data",
    "List-Experiments",
    "Get-Experiment",
    "Get-Experiment-Setup-Guidance",
    "Get-Experiment-Results-Interpretation-Guidance",
    "Explain-Experiment-Health-Check",
    "Search-Prior-Experiments",
    "List-Feature-Flags",
    "Get-Feature-Flag",
    "Get-Feature-Flag-Setup-Guidance",
    "Get-Feature-Flag-Lifecycle-Guidance",
    "List-Agent-Intelligence-Usage-Reports",
    "List-Agent-Intelligence-Conversations",
    "Get-Agent-Intelligence-Conversation",
    "Get-Audit-Log",
  ],
  credentialFields: [],
  healthCheck: { name: "Get-Projects", params: {} },
  writeTools: [
    "Create-Dashboard",
    "Update-Dashboard",
    "Duplicate-Dashboard",
    "Delete-Dashboard",
    "Edit-Event",
    "Edit-Property",
    "Bulk-Edit-Events",
    "Bulk-Edit-Properties",
    "Create-Tag",
    "Rename-Tag",
    "Delete-Tag",
    "Dismiss-Issues",
    "Dismiss-Duplicate-Group",
    "Merge-Group",
    "Update-Business-Context",
    "Create-Custom-Property",
    "Update-Custom-Property",
    "Create-Cohort",
    "Update-Cohort",
    "Delete-Cohort",
    "Create-Lookup-Table",
    "Update-Lookup-Table",
    "Create-Metric",
    "Update-Metric",
    "Create-Experiment",
    "Update-Experiment",
    "Create-Feature-Flag",
    "Update-Feature-Flag",
  ],
  buildHttpUrl(credentials) {
    const accessToken = credentials["accessToken"];
    if (typeof accessToken !== "string" || accessToken.length === 0) {
      throw new Error("Mixpanel credentials missing accessToken");
    }
    return {
      url: "https://mcp.mixpanel.com/mcp",
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    };
  },
};
