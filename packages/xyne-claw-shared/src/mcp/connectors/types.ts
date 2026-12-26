/** Connector adapters: how a connection's credentials become an MCP server launch. */

export interface CredentialField {
  readonly name: string;
  readonly label: string;
  readonly type: "text" | "password";
  readonly placeholder: string;
  readonly optional?: boolean;
}

export interface PennyDropTool {
  readonly name: string;
  readonly params: Record<string, unknown>;
}

/**
 * Adapter that spawns a local MCP server process and communicates via stdio.
 */
export interface StdioMcpAdapter {
  readonly transport: "stdio";
  readonly type: string;
  readonly credentialFields: readonly CredentialField[];
  readonly healthCheck: PennyDropTool;
  /** Known write tools, for labels. Approval is decided by `readTools`. */
  readonly writeTools?: readonly string[];
  /**
   * Tools that run without the user's approval. Approval is default-deny: every
   * other tool asks, including one the server adds later. `writeTools` only labels
   * known writes (pickers, the tool index); it never lets a tool through.
   */
  readonly readTools?: readonly string[];
  /**
   * Writes that need no approval because they only change the caller's own private data, which no
   * one else can see (the second brain's build tools write only into the caller's own Brain; the
   * backend enforces that scope). Listed apart from `readTools` so they are not mislabelled as reads.
   */
  readonly selfScopedWrites?: readonly string[];
  /**
   * Tool names to expose in the agent-config picker even when the `tools` table
   * has not been synced for this server yet (e.g. a bot-token server whose
   * sync only fires at user-creation time). Independent of `writeTools` — does
   * NOT imply HITL gating. Use for autonomous/system tools that should still
   * be selectable in the UI without a per-user "Connect" round-trip.
   */
  readonly staticTools?: readonly string[];
  readonly forwardFiles?: boolean;
  buildCommand(credentials: Record<string, unknown>): {
    cmd: string;
    args: string[];
    env: Record<string, string>;
    files?: Record<string, string>;
    /** The addresses in its credentials that the server connects to; none when it has fixed ones, or checks them itself. See LaunchSpec. */
    connectsTo: string[];
  };
}

/**
 * Adapter that connects to an already-running remote MCP server over Streamable HTTP.
 * The remote server exposes a single HTTP endpoint (e.g. /mcp) for JSON-RPC.
 */
export interface HttpMcpAdapter {
  readonly transport: "http";
  readonly type: string;
  readonly credentialFields: readonly CredentialField[];
  readonly healthCheck: PennyDropTool;
  /** Known write tools, for labels. Approval is decided by `readTools`. */
  readonly writeTools?: readonly string[];
  /**
   * Tools that run without the user's approval. Approval is default-deny: every
   * other tool asks, including one the server adds later. `writeTools` only labels
   * known writes (pickers, the tool index); it never lets a tool through.
   */
  readonly readTools?: readonly string[];
  /**
   * Writes that need no approval because they only change the caller's own private data, which no
   * one else can see (the second brain's build tools write only into the caller's own Brain; the
   * backend enforces that scope). Listed apart from `readTools` so they are not mislabelled as reads.
   */
  readonly selfScopedWrites?: readonly string[];
  /** Picker-only fallback list; see StdioMcpAdapter.staticTools. */
  readonly staticTools?: readonly string[];
  readonly forwardFiles?: boolean;
  buildHttpUrl(credentials: Record<string, unknown>): { url: string; headers: Record<string, string> };
}

export type McpAdapter = StdioMcpAdapter | HttpMcpAdapter;
