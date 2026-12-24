/**
 * The per-connector OAuth descriptor every self-serve OAuth connector exports (google,
 * microsoft, docusign, egnyte, miro, …): which server type it is and how to start its sign-in.
 *
 * claw-auth never reads a stored token back and never refreshes one: the data plane refreshes
 * an expiring token when it opens a connection (oauth.rs provider table) and hands the re-sealed
 * row back (/internal/mcp-credentials/store).
 */

import { CONFIG } from "../config.js";

export function connectorDashboard(server: string, workspaceId: string | null): string {
  const base = CONFIG.spacesAppUrl?.replace(/\/+$/, "");
  return base && workspaceId ? `${base}/${encodeURIComponent(workspaceId)}/ai/library/mcp/${encodeURIComponent(server)}` : `${CONFIG.frontendUrl}v3/mcp`;
}

export interface OAuthTokenProvider {
  /** McpServer.type used to find the user's connection row. */
  serverType: string;
  authorize?(userId: string, opts: OAuthAuthorizeOptions): Promise<string>;
}

export interface OAuthAuthorizeOptions {
  deviceSignature: string;
  returnTo?: string | undefined;
  /** The desktop app's hand-back, `{ scheme, proof }` (lib/oauth-state.ts); checked there. */
  app?: unknown;
}
