/**
 * Single source of truth for which MCP server types authenticate via per-user
 * browser OAuth (a redirect/login flow) rather than a pasteable secret.
 *
 * Used by:
 *  - credentials-loader (resolution: OAuth types resolve to the user's own row, by handle)
 *  - the /servers API (decorates each server with `oauth` so the UI can tell
 *    OAuth connectors apart WITHOUT hardcoding a list in the frontend)
 *
 * The OAuth providers also mark their rows `isOauth`; the static set covers the built-in
 * google/microsoft connectors.
 */
export const OAUTH_SERVER_TYPES = new Set<string>(["google", "microsoft"]);

/** OAuth by built-in type, or the McpServer.isOauth flag (set by the OAuth providers). */
export function isOAuthServer(type: string, isOauth?: boolean): boolean {
  return isOauth === true || OAUTH_SERVER_TYPES.has(type);
}
