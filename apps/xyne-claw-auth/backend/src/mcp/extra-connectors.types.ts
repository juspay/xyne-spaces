/** Credentials for a connector, read from deployment env. */
export interface EnvCredentials {
  connectionId: string;
  credentials: Record<string, unknown>;
}

/** Additional MCP connectors added to the built-in ones. */
export interface ExtraConnectors {
  /** Server types whose tool list is shared by every user. */
  sharedToolListTypes: readonly string[];
  /** Server types apps may not use. */
  platformInternalTypes: readonly string[];
  /** Connectors added to every agent, when their catalog row is enabled and `available(orgId)` is true. */
  globalConnectors: ReadonlyArray<{ serverType: string; available(orgId: string | null | undefined): boolean }>;
  /**
   * Env credentials for a server type in an org: `undefined` when the type is not handled
   * here (in any org), `null` when it is but nothing is configured for that org.
   * Read through lib/deployment-connectors.ts.
   */
  envCredentials(serverType: string, orgId: string | null | undefined): EnvCredentials | null | undefined;
}
