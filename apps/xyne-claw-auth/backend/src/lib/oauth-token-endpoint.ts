/**
 * The per-connector OAuth descriptor every self-serve OAuth connector exports (google,
 * microsoft, docusign, egnyte, miro, …): which server type it is and how to start its sign-in.
 *
 * claw-auth never reads a stored token back and never refreshes one: the data plane refreshes
 * an expiring token when it opens a connection (oauth.rs provider table) and hands the re-sealed
 * row back (/internal/mcp-credentials/store).
 */

export interface OAuthTokenProvider {
  /** McpServer.type used to find the user's connection row. */
  serverType: string;
  /**
   * Build the provider consent URL — the body of the connector's
   * `POST /users/:userId/oauth/<type>/authorize` route, exposed so an internal
   * caller (routes/app-connectors-internal.ts) can start the same flow without
   * an HTTP hop to itself. `returnTo` is validated inside (lib/oauth-return.ts).
   */
  authorize?(userId: string, opts?: OAuthAuthorizeOptions): Promise<string>;
}

export interface OAuthAuthorizeOptions {
  returnTo?: string | undefined;
  /** The desktop app's hand-back, `{ scheme, proof }` (lib/oauth-state.ts); checked there. */
  app?: unknown;
  /** Only honoured by providers whose route accepts a scope override. */
  scope?: string | undefined;
}
