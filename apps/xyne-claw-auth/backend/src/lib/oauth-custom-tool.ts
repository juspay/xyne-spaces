/**
 * Google and Microsoft tools (gmail, calendar, drive, outlook, teams, …) are served by their
 * connectors' MCP servers (google-server, microsoft-server), with the user's access token. An
 * approved write runs there through the data plane like any other connector's
 * (lib/mcp-connection-relay.ts); claw-auth never holds the token.
 */
export type OAuthProvider = "google" | "microsoft";

export function isOAuthProvider(serverType: string): serverType is OAuthProvider {
  return serverType === "google" || serverType === "microsoft";
}
