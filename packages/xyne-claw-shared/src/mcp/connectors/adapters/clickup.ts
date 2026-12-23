import type { HttpMcpAdapter } from "../types.js";

/**
 * ClickUp MCP adapter.
 *
 * ClickUp MCP is a fully hosted HTTP endpoint at https://mcp.clickup.com/mcp.
 * Auth: OAuth 2.1 with DCR + PKCE (public client, token_endpoint_auth_method:
 * none) — confirmed against ClickUp's own discovery document. The stored
 * credentials contain { clientId, accessToken, refreshToken, expires }; we
 * pass the access token as a Bearer header.
 *
 * OAuth discovery: https://mcp.clickup.com/.well-known/oauth-authorization-server
 *   issuer:                  https://mcp.clickup.com
 *   authorization_endpoint:  https://mcp.clickup.com/oauth/authorize
 *   token_endpoint:          https://mcp.clickup.com/oauth/token
 *   registration_endpoint:   https://mcp.clickup.com/oauth/register
 *   token_endpoint_auth:     none (public client)
 *   PKCE:                    S256
 *
 * There is no long-lived personal-access-token flow for this server — a
 * manually pasted "Bearer token" (as a self-serve form field would collect)
 * is not how a user obtains one in the first place, and it wouldn't refresh.
 * The data plane runs the sign-in (its plane/connect.rs).
 */
export const clickupAdapter: HttpMcpAdapter = {
  transport: "http",
  type: "clickup",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  // From the vendor's published tool list (the hosted server lists tools only with credentials).
  readTools: [
    "clickup_get_task",
    "clickup_filter_tasks",
    "clickup_get_custom_fields",
    "clickup_get_current_time_entry",
    "clickup_get_time_entries",
    "clickup_get_task_time_in_status",
    "clickup_get_bulk_tasks_time_in_status",
    "clickup_download_task_attachment",
    "clickup_get_task_comments",
    "clickup_get_threaded_comments",
    "clickup_list_document_pages",
    "clickup_get_document_pages",
    "clickup_list_document_page_attachments",
    "clickup_download_document_page_attachment",
    "clickup_get_chat_channels",
    "clickup_get_chat_channel_messages",
    "clickup_get_chat_message_replies",
    "clickup_get_list",
    "clickup_get_folder",
    "clickup_get_workspace_hierarchy",
    "clickup_get_workspace_members",
    "clickup_find_member_by_name",
    "clickup_resolve_assignees",
    "clickup_get_user",
    "clickup_search_reminders",
    "clickup_search",
    "clickup_get_operators",
    "clickup_get_schema",
  ],
  // No form fields — connection is created exclusively via the OAuth flow.
  credentialFields: [],
  // tools/list-based probe: ClickUp doesn't publish a canonical parameter-free
  // read tool name in its docs, so fall back to the generic list-tools sentinel
  // (see health.ts) rather than guess a tool identifier that might not exist.
  healthCheck: { name: "__list_tools__", params: {} },
  // Left empty deliberately — ClickUp's docs (developer.clickup.com/docs/mcp-tools)
  // only publish human-readable titles ("Create Task", "Delete task", ...), not
  // the machine tool identifiers tools/list actually returns. Populate this
  // allowlist from a live tools/list call once connected.
  writeTools: [],
  buildHttpUrl(credentials) {
    return {
      url: "https://mcp.clickup.com/mcp",
      headers: {
        Authorization: `Bearer ${String(credentials["accessToken"] ?? "")}`,
      },
    };
  },
};
