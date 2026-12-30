import type { HttpMcpAdapter } from "../types.js";

/**
 * Floo hosted MCP — Streamable HTTP at https://api.getfloo.com/mcp.
 *
 * Floo lets you build and run production web apps with your agent: hosting,
 * Postgres, auth, scheduled jobs and storage, managed through MCP (40 tools).
 * Docs: https://getfloo.com/docs/guides/mcp
 *
 * Auth: OAuth, or a long-lived Floo API key sent as a Bearer header. The
 * pasted-key flow is the one this adapter collects: the user creates a key in
 * Floo and pastes it here, where it is stored as `apiKey` and sent as
 * `Authorization: Bearer <key>` (the `FLOO_KEY` credential in Floo's own
 * docs). If an OAuth flow stores an `accessToken` instead, that is accepted
 * as a fallback so both credential shapes keep working.
 */
export const flooAdapter: HttpMcpAdapter = {
  transport: "http",
  type: "floo",
  // No readTools on purpose: Floo's docs describe the server's 40 tools by
  // capability (apps, Postgres, auth, scheduled jobs, storage) but do not
  // publish the exact machine tool identifiers, and the hosted server lists
  // tools only with credentials. Approval is default-deny, so every tool
  // asks until this allowlist is populated from a live tools/list call.
  readTools: [],
  credentialFields: [
    { name: "apiKey", label: "Floo API Key", type: "password", placeholder: "Your Floo API key (FLOO_KEY)" },
  ],
  // tools/list-based probe: Floo does not publish a canonical parameter-free
  // read tool name in its docs, so fall back to the generic list-tools
  // sentinel (see health handling for the other remote adapters) rather than
  // guess a tool identifier that might not exist.
  healthCheck: { name: "__list_tools__", params: {} },
  // Left empty deliberately, for the same reason as readTools: populate the
  // known write tools (deploys, env changes, database writes, and similar)
  // from a live tools/list call once connected.
  writeTools: [],
  buildHttpUrl(credentials) {
    const apiKey = credentials["apiKey"] ?? credentials["accessToken"];
    if (typeof apiKey !== "string" || apiKey.length === 0) {
      throw new Error("Floo credentials missing apiKey");
    }
    return {
      url: "https://api.getfloo.com/mcp",
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
    };
  },
};
