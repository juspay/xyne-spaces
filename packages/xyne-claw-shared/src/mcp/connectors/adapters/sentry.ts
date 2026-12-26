import type { StdioMcpAdapter } from "../types.js";

/**
 * Sentry MCP — official `@sentry/mcp-server`. Replaces the two legacy self-serve
 * connectors after the stdio-launchConfig lockdown: `sentry` (stored the token as
 * `apiKey`) and `sentry-mcp` (stored it as `sentryAccessToken`). One adapter,
 * registered for both types; buildCommand reads whichever key is present so
 * existing creds keep working with no reconnect. New connections use `accessToken`.
 */
export const sentryAdapter: StdioMcpAdapter = {
  transport: "stdio",
  type: "sentry",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  readTools: [
    "whoami",
    "find_organizations",
    "find_teams",
    "find_projects",
    "find_releases",
    "get_replay_details",
    "get_event_attachment",
    "search_events",
    "find_dsns",
    "search_docs",
    "get_doc",
    "search_issues",
    "search_issue_events",
    "get_profile_details",
    "get_sentry_resource",
    "get_issue_tag_values",
  ],
  healthCheck: { name: "whoami", params: {} },
  writeTools: [
    "create_issue", "update_issue", "resolve_issue",
    "create_project", "create_team", "create_dsn",
  ],
  credentialFields: [
    { name: "accessToken", label: "Sentry User Access Token", type: "password", placeholder: "sntrys_..." },
  ],
  buildCommand(credentials) {
    const token = String(
      credentials["accessToken"] ?? credentials["sentryAccessToken"] ?? credentials["apiKey"] ?? "",
    );
    return {
      cmd: "npx",
      connectsTo: [],
      args: ["-y", "@sentry/mcp-server@0.36.0", `--access-token=${token}`],
      env: {},
    };
  },
};
