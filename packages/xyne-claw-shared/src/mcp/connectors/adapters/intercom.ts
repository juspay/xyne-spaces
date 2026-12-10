import type { HttpMcpAdapter } from "../types.js";

/**
 * Intercom's hosted MCP server, reached directly over HTTP with the access token
 * as a Bearer header. (It used to run through `npx mcp-remote` to the same URL,
 * which put the token on the command line.)
 */
export const intercomAdapter: HttpMcpAdapter = {
  transport: "http",
  type: "intercom",
  // Tools that run without approval. Every other tool, including any the server adds later, asks.
  // From the vendor's published tool list (the hosted server lists tools only with credentials).
  readTools: [
    "search",
    "fetch",
    "search_conversations",
    "get_conversation",
    "search_contacts",
    "get_contact",
    "list_companies",
    "get_company",
    "list_articles",
    "search_articles",
    "get_article",
    "list_audiences",
    "get_operator_response",
    "get_proposal_details",
  ],
  healthCheck: { name: "ic_list_conversations", params: {} },
  writeTools: [],
  credentialFields: [
    { name: "accessToken", label: "Intercom Access Token", type: "password", placeholder: "your-intercom-access-token" },
  ],
  buildHttpUrl(credentials) {
    return {
      url: "https://mcp.intercom.com/mcp",
      headers: { Authorization: `Bearer ${String(credentials["accessToken"] ?? "")}` },
    };
  },
};
