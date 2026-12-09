import type { HttpMcpAdapter } from "../types.js";

/**
 * JotForm MCP adapter.
 *
 * JotForm MCP is a fully hosted HTTP server at https://mcp.jotform.com.
 * Auth is OAuth 2.1 with DCR + PKCE — handled by the jotform-oauth routes.
 * The stored credentials contain { clientId, accessToken, refreshToken, expires }.
 * We simply pass the access token as a Bearer header here.
 *
 * OAuth discovery: https://mcp.jotform.com/.well-known/oauth-authorization-server
 */
export const jotformAdapter: HttpMcpAdapter = {
  transport: "http",
  type: "jotform",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  // From the vendor's published tool list (the hosted server lists tools only with credentials).
  readTools: [
    "form_list",
    "get_submissions",
    "fetch",
    "search",
    "list_submissions",
    "get_signers",
    "get_signing_status",
    "list_sign_submissions",
    "get_teams",
    "get_embed_code",
    "open_form_builder",
  ],
  // No form fields — connection is created exclusively via the OAuth flow.
  credentialFields: [],
  // `form_list` is parameter-free and is the canonical JotForm "who am I" probe.
  healthCheck: { name: "form_list", params: {} },
  writeTools: [
    "create_form",
    "edit_form",
    "create_submission",
  ],
  buildHttpUrl(credentials) {
    return {
      url: "https://mcp.jotform.com",
      headers: {
        Authorization: `Bearer ${String(credentials["accessToken"] ?? "")}`,
      },
    };
  },
};
