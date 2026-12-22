import type { HttpMcpAdapter } from "../types.js";

/**
 * Sentry hosted MCP — Streamable HTTP at https://mcp.sentry.dev/mcp.
 * Auth: OAuth 2.1 with DCR + PKCE (public client); handled by
 * the data plane (its plane/oauth.rs), which seals { clientId, accessToken,
 * refreshToken, expires }. The pasted-token `sentry` connector (stdio
 * `@sentry/mcp-server`) stays as-is alongside this one.
 *
 * OAuth discovery: https://mcp.sentry.dev/.well-known/oauth-authorization-server
 *   authorization_endpoint:  https://mcp.sentry.dev/oauth/authorize
 *   token_endpoint:          https://mcp.sentry.dev/oauth/token
 *   registration_endpoint:   https://mcp.sentry.dev/oauth/register
 *   token_endpoint_auth:     none | client_secret_basic | client_secret_post
 *   PKCE:                    S256
 *
 * The client `scope` is not used: the user picks permissions ("skills") on
 * Sentry's consent screen, and the server maps them to Sentry API scopes.
 */
export const sentryRemoteAdapter: HttpMcpAdapter = {
  transport: "http",
  type: "sentry-remote",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  // From the vendor's published tool list (the hosted server lists tools only with credentials).
  readTools: [
    "whoami",
    "find_organizations",
    "find_teams",
    "find_project_members",
    "find_projects",
    "find_releases",
    "get_release_details",
    "find_dashboards",
    "get_dashboard_details",
    "find_monitors",
    "get_monitor_details",
    "find_uptime_monitors",
    "get_uptime_monitor_details",
    "find_metric_monitors",
    "get_metric_monitor_details",
    "find_alert_rules",
    "get_alert_rule",
    "get_alert_options",
    "get_issue_details",
    "get_event_stacktrace",
    "get_issue_activity",
    "get_issue_breadcrumbs",
    "get_issue_user_reports",
    "get_issue_tag_values",
    "get_trace_details",
    "get_span_details",
    "get_replay_details",
    "get_event_attachment",
    "search_attributes",
    "search_errors",
    "search_logs",
    "search_traces",
    "search_metrics",
    "search_profiles",
    "search_replays",
    "search_events",
    "render_sentry_chart",
    "render_issue_chart",
    "find_dsns",
    "search_docs",
    "get_doc",
    "search_issues",
    "find_related_issues",
    "search_issue_events",
    "find_dropped_events",
    "get_profile",
    "get_profile_details",
    "get_sentry_mcp_info",
    "get_sentry_resource",
    "get_snapshot",
    "get_snapshot_image",
    "get_latest_base_snapshot",
    "get_agent_conversation_details",
    "get_ai_conversation_details",
    "search_agent_conversations",
    "search_ai_conversations",
    "search_sentry_tools",
  ],
  credentialFields: [],
  // The hosted server doesn't expose `whoami` (the stdio package does);
  // find_organizations is always present and only needs org:read.
  healthCheck: { name: "find_organizations", params: {} },
  writeTools: [
    "add_issue_note",
    "add_team_to_project",
    "analyze_issue_with_seer",
    "create_alert_rule",
    "create_dsn",
    "create_metric_monitor",
    "create_project",
    "create_team",
    "create_uptime_monitor",
    "delete_alert_rule",
    "delete_metric_monitor",
    "delete_monitor_environment",
    "delete_uptime_monitor",
    // Proxy that can invoke any other Sentry tool, write ones included.
    "execute_sentry_tool",
    "link_issue",
    "onboarding_status_update",
    "remove_team_from_project",
    "unlink_issue",
    "update_alert_rule",
    "update_dsn",
    "update_issue",
    "update_metric_monitor",
    "update_project",
    "update_uptime_monitor",
  ],
  buildHttpUrl(credentials) {
    const accessToken = credentials["accessToken"];
    if (typeof accessToken !== "string" || accessToken.length === 0) {
      throw new Error("Sentry credentials missing accessToken");
    }
    return {
      url: "https://mcp.sentry.dev/mcp",
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    };
  },
};
