/** DocuSign's MCP server: `DOCUSIGN_ENVIRONMENT=production`, else the developer sandbox's. */

const isProd = process.env["DOCUSIGN_ENVIRONMENT"] === "production";

export const DOCUSIGN_MCP_URL_PROD = "https://mcp.docusign.com/mcp";
export const DOCUSIGN_MCP_URL_DEMO = "https://mcp-d.docusign.com/mcp";

/** Returns the DocuSign MCP URL for a given account `base_uri`. */
export function resolveDocuSignMcpUrl(baseUri: string | undefined): string {
  // base_uri from /oauth/userinfo is the per-account API host, e.g.
  // https://demo.docusign.net (sandbox) or https://na2.docusign.net (prod).
  // We use it primarily as a sandbox/prod tiebreaker; if it's missing we fall
  // back to DOCUSIGN_ENVIRONMENT to avoid accidentally routing prod traffic
  // to the demo MCP server.
  if (baseUri && baseUri.startsWith("https://demo.docusign.net")) {
    return DOCUSIGN_MCP_URL_DEMO;
  }
  if (baseUri && baseUri.startsWith("https://")) {
    return DOCUSIGN_MCP_URL_PROD;
  }
  return isProd ? DOCUSIGN_MCP_URL_PROD : DOCUSIGN_MCP_URL_DEMO;
}
