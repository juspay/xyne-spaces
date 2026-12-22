export type { CredentialField, HttpMcpAdapter, McpAdapter, PennyDropTool, StdioMcpAdapter } from "xyne-claw-shared/mcp/connectors/types";
import type { CredentialField, PennyDropTool } from "xyne-claw-shared/mcp/connectors/types";
import type { HttpTemplate } from "xyne-claw-shared/mcp/connectors/launch";

export interface McpToolInfo {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly serviceName?: string;
  readonly backendId?: string;
  readonly selectionKey?: string;
  /**
   * The tool DECLARES that it never mutates anything.
   *
   * Without a declaration, claw's open-palette gate falls back to guessing
   * risk from the name (`classifyToolRisk`), which leans write on purpose —
   * and that heuristic reads "star" as a mutation, so read-only tools like
   * `github-list-stargazers` get refused by a read palette. Set this only for
   * tools that genuinely cannot write; it is the source of record that
   * overrides the guess.
   *
   * NOT inferable from a connector's `writeTools`: that list is the
   * human-approval allowlist (GitHub gates 3 tools), so "absent from it"
   * would wrongly mark `create_issue` read-only.
   */
  readonly readOnly?: boolean;
}

export interface McpServerTools {
  readonly serverType: string;
  readonly serverName: string;
  readonly displayName?: string;
  readonly tools: McpToolInfo[];
  readonly writeTools: readonly string[];
  /**
   * Set when the group exists ONLY because a subagent definition carries the
   * credentials for this server. xyne-claw uses it to keep those tools inside
   * the subagent's palette instead of the parent agent's direct tools.
   */
  readonly sourceSubagent?: { readonly id: string; readonly name: string };
}

export interface McpCallResult {
  readonly content: string;
  readonly citations?: import("xyne-claw-shared").Citation[];
  /** Binary files lifted out of the MCP result (EmbeddedResource blobs / image /
   *  audio) to forward to the user as attachments. Only populated for tools in
   *  the runner's FILE_FORWARDING_TOOLS allowlist. */
  readonly attachments?: ReadonlyArray<{ fileName: string; mimeType: string; data: string }>;
  /**
   * Optional debug metadata lifted from the MCP `_meta.debug` field. Currently
   * populated by `spaces-search` with the Vespa YQL + bound
   * params that produced the response. Travels alongside `content` — claw
   * never includes it in the LLM-visible tool result, just stashes via
   * takeDebug() and pins on the persisted ToolInvocation row.
   */
  readonly debug?: Record<string, unknown>;
  /** Set only for a Spaces call: its non-sealed facts (ids, links, kinds, counts); `content` is a summary of them. */
  readonly facts?: Readonly<Record<string, string>>;
}


export interface CredentialFormDefinition {
  readonly fields: readonly CredentialField[];
}


export interface WriteToolPolicy {
  readonly mode?: "allowlist" | "denylist" | "allAsk" | "allowAll";
  readonly tools?: readonly string[];
}

export interface StdioLaunchConfig {
  readonly cmd: string;
  readonly args: readonly string[];
  readonly env: Record<string, string>;
  /**
   * Files the server needs on disk (name → content), e.g. a key file. Written
   * 0600 into a per-session temp dir where the server runs; `{{file:<name>}}`
   * in args or env is replaced with the file's path. Removed with the session.
   */
  readonly files?: Record<string, string>;
}

export interface HttpLaunchConfig {
  readonly url: string;
  readonly headers: Record<string, string>;
}




export interface ResolvedConnectorDefinition {
  readonly type: string;
  readonly transport: "stdio" | "http";
  readonly credentialFields: readonly CredentialField[];
  readonly healthCheck: PennyDropTool;
  readonly writeTools: readonly string[];
  /** Tools that run without approval (the adapter's `readTools`); anything else asks. */
  readonly readTools: readonly string[];
  /** Writes to the caller's own private data only (the adapter's `selfScopedWrites`): no approval. */
  readonly selfScopedWrites?: readonly string[];
  /** Parsed write-tool policy for dynamic (DB) connectors. When present it drives
   *  write-tool gating by mode (allowlist/denylist/allAsk/allowAll); static
   *  adapters leave it undefined and are gated by `writeTools`. */
  readonly writePolicy?: WriteToolPolicy;
  /** Picker-only fallback list; see StdioMcpAdapter.staticTools. */
  readonly staticTools: readonly string[];
  /** When true, binary content (EmbeddedResource blob / image / audio) returned
   *  by this server's tools is forwarded to the user as a file attachment. */
  readonly forwardFiles: boolean;
  buildStdioCommand(credentials: Record<string, unknown>): StdioLaunchConfig;
  buildHttpConfig(credentials: Record<string, unknown>): HttpLaunchConfig;
  /** A catalog-defined http connector's templates, for the MCP service to fill (dispatched calls). */
  readonly httpTemplate?: HttpTemplate;
}
