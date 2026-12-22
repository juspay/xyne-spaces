import type { HttpMcpAdapter } from "../types.js";

/**
 * Fireflies hosted MCP — Streamable HTTP at https://api.fireflies.ai/mcp.
 * Auth: OAuth 2.1 with DCR + PKCE (public client); handled by
 * the data plane (its plane/oauth.rs), which seals { clientId, accessToken,
 * refreshToken, expires }.
 *
 * OAuth discovery: https://api.fireflies.ai/.well-known/oauth-authorization-server
 *   authorization_endpoint:  https://api.fireflies.ai/authorize
 *   token_endpoint:          https://api.fireflies.ai/token
 *   registration_endpoint:   https://api.fireflies.ai/register
 *   token_endpoint_auth:     none | client_secret_post
 *   scopes:                  profile email
 *   PKCE:                    S256
 *
 * Tools: https://docs.fireflies.ai/mcp-tools/overview
 */
export const firefliesRemoteAdapter: HttpMcpAdapter = {
  transport: "http",
  type: "fireflies-remote",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  // From the vendor's published tool list (the hosted server lists tools only with credentials).
  readTools: [
    "fireflies_search",
    "fireflies_get_transcripts",
    "fireflies_get_transcript",
    "fireflies_fetch",
    "fireflies_get_summary",
    "fireflies_get_active_meetings",
    "fireflies_get_analytics",
    "fireflies_list_channels",
    "fireflies_get_channel",
    "fireflies_get_soundbites",
    "fireflies_get_transcript_parts",
    "fireflies_get_user",
    "fireflies_get_usergroups",
    "fireflies_get_user_contacts",
    "fireflies_get_rule_executions",
    "fireflies_open_app",
    "fireflies_show_meeting",
    "fred_session_search",
    "fred_session_events",
    "fred_session_gather",
    "fred_session_attachments",
  ],
  credentialFields: [],
  healthCheck: { name: "fireflies_get_user", params: {} },
  writeTools: [
    "fireflies_share_meeting",
    "fireflies_revoke_meeting_access",
    "fireflies_update_meeting_title",
    "fireflies_move_meeting",
    "fireflies_create_soundbite",
  ],
  buildHttpUrl(credentials) {
    const accessToken = credentials["accessToken"];
    if (typeof accessToken !== "string" || accessToken.length === 0) {
      throw new Error("Fireflies credentials missing accessToken");
    }
    return {
      url: "https://api.fireflies.ai/mcp",
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    };
  },
};
