import type { HttpMcpAdapter } from "../types.js";

/**
 * Notion hosted MCP — Streamable HTTP at https://mcp.notion.com/mcp.
 * Auth: OAuth 2.1 with DCR + PKCE (public client, token_endpoint_auth_method:
 * none); an internal `ntn_` integration token is NOT accepted here — that one
 * belongs to the stdio `notion` connector. Stored credentials come from
 * the data plane (its plane/oauth.rs) as { clientId, accessToken, refreshToken,
 * expires }.
 *
 * OAuth discovery: https://mcp.notion.com/.well-known/oauth-authorization-server
 *   issuer:                  https://mcp.notion.com
 *   authorization_endpoint:  https://mcp.notion.com/authorize
 *   token_endpoint:          https://mcp.notion.com/token
 *   registration_endpoint:   https://mcp.notion.com/register
 *   token_endpoint_auth:     none (public client)
 *   PKCE:                    S256
 */
export const notionRemoteAdapter: HttpMcpAdapter = {
  transport: "http",
  type: "notion-remote",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  // From the vendor's published tool list (the hosted server lists tools only with credentials).
  readTools: [
    "notion-search",
    "notion-ai-search",
    "notion-connector-search",
    "notion-fetch",
    "notion-list-pages",
    "notion-list-page-backlinks",
    "notion-query-meeting-notes",
    "notion-get-self",
    "notion-get-teams",
    "notion-get-groups",
    "notion-get-users",
    "notion-get-tool-access",
    "notion-get-comments",
    "notion-get-suggested-edit",
    "notion-get-version-changes",
    "notion-view-version",
    "notion-query-data-sources",
    "notion-get-async-task",
    "notion-download-attachment",
    "notion-get-file-download-urls",
    "notion-get-enabled-skills",
    "notion-download-skill",
    "notion-memory-search",
    "notion-search-agents",
    "notion-query-sessions",
    "notion-search-sessions",
    "notion-get-session-status",
    "notion-list-session-events",
    "notion-read-session-event",
    "notion-calendar-list-calendars",
    "notion-calendar-list-events",
    "notion-calendar-list-coworkers-events",
    "notion-calendar-list-calendar-resources",
    "notion-calendar-list-contacts",
  ],
  credentialFields: [],
  healthCheck: { name: "notion-get-teams", params: {} },
  writeTools: [
    "notion-create-file-upload",
    "notion-create-attachment",
    "notion-create-pages",
    "notion-update-page",
    "notion-convert-page-to-skill",
    "notion-move-pages",
    "notion-duplicate-page",
    "notion-create-database",
    "notion-create-folder",
    "notion-update-data-source",
    "notion-create-view",
    "notion-update-view",
    "notion-create-comment",
    "notion-spawn-session",
    "notion-send-message-to-session",
    "notion-wait-session",
    "notion-stop-session",
  ],
  buildHttpUrl(credentials) {
    return {
      url: "https://mcp.notion.com/mcp",
      headers: {
        Authorization: `Bearer ${String(credentials["accessToken"] ?? "")}`,
      },
    };
  },
};
