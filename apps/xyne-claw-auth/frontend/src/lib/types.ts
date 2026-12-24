import { hasAnyMarker } from "../../../../../packages/xyne-claw-shared/src/text-refs";
export interface User {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly googleId: string;
}

export interface McpServer {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly url: string;
  readonly description: string | null;
  readonly transport?: string;
  readonly enabled?: boolean;
  /** True when this connector authenticates via per-user browser OAuth (set by
   *  the backend from the canonical OAuth set / connectorMeta.authMethod). Such
   *  connectors can't be pinned credential-less — they use the OAuth flow. */
  readonly oauth?: boolean;
  /** True for the platform's built-in connectors; custom (org) connectors carry `orgId`. */
  readonly builtIn?: boolean;
  readonly orgId?: string;
  /** A custom connector's definition version, sent back when approving it. */
  readonly definitionUpdatedAt?: string;
  readonly credentialForm?: { fields?: CredentialField[] } | null;
  readonly credentialSchema?: Record<string, unknown> | null;
  readonly launchConfigTemplate?: { cmd?: string; args?: string[]; env?: Record<string, string> } | null;
  readonly httpConfigTemplate?: { url?: string; headers?: Record<string, string> } | null;
  readonly healthcheckSpec?: { name?: string; params?: Record<string, unknown> } | null;
  readonly writeToolPolicy?: { mode?: "allowlist" | "denylist" | "allAsk" | "allowAll"; tools?: string[] } | null;
  readonly connectorMeta?: Record<string, unknown> | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UserConnection {
  readonly id: string;
  readonly userId: string;
  readonly mcpServerId: string;
  readonly mcpServer: McpServer;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface HealthResult {
  readonly healthy: boolean;
  readonly message: string;
  readonly latencyMs: number;
}

export interface CredentialField {
  readonly name: string;
  readonly label: string;
  readonly type: "text" | "password";
  readonly placeholder: string;
  readonly optional?: boolean;
}

export interface Gateway {
  readonly id: string;
  readonly type: string;
  readonly name: string;
  readonly config: Record<string, unknown>;
  readonly enabled: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** A service registered with the MCP Gateway registry (UI list view). */
export interface GatewayServiceRow {
  readonly serviceName: string;
  readonly backendId: string;
  readonly backendUrl: string;
  readonly xAuthHeaderName: string | null;
  readonly tokenEndpointUrl: string | null;
  readonly toolCount: number;
}

/** A pending/approved/rejected MCP-gateway registration request. */
export interface GatewayServiceRequest {
  readonly id: string;
  readonly serviceName: string;
  readonly backendId: string;
  readonly backendUrl: string;
  readonly tokenEndpointUrl: string | null;
  readonly xAuthHeaderName: string | null;
  readonly toolCount: number;
  readonly status: "pending" | "approved" | "rejected" | string;
  readonly requestedByUserId: string;
  readonly reviewedByUserId: string | null;
  readonly reviewedAt: string | null;
  readonly createdAt: string;
}

export interface GatewayIdentity {
  readonly id: string;
  readonly gatewayId: string;
  readonly externalUserId: string;
  readonly userId: string;
  readonly user: { readonly name: string; readonly email: string };
  readonly createdAt: string;
}

export interface AgentTool {
  readonly id: string;
  readonly toolId: string;
  readonly permission: string;
  readonly tool: { readonly slug: string; readonly name: string; readonly source: string; readonly description?: string };
}

export interface AgentSkill {
  readonly id: string;
  readonly skillId: string;
  readonly skill: { readonly slug: string; readonly name: string; readonly description: string; readonly content: string };
}

/** Per-agent Knowledge Base grant — references a spaces Collection (and
 *  optionally a single file). fileId = null grants the whole collection.
 *  See AgentCollection in xyne-claw-auth's prisma schema. */
export interface AgentCollection {
  readonly id: string;
  readonly agentId: string;
  readonly collectionId: string;
  readonly fileId: string | null;
  readonly createdAt: string;
}

export interface AgentShare {
  readonly id: string;
  readonly userId: string;
  readonly role: string;
  readonly user: { readonly id: string; readonly name: string; readonly email: string };
}

export interface AgentLight {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly color: string;
  readonly scope: string;
  readonly delegationTier?: "standard" | "orchestrator";
  readonly ownerUserId: string | null;
  readonly createdBy?: string | null;
  readonly orgId?: string;
  readonly orgName?: string | null;
  readonly enabled: boolean;
  readonly isDefault?: boolean;
  readonly activePromptVersion?: number | null;
  readonly activePromptVersionId?: string | null;
  readonly modelId?: string;
  readonly spacesAppId?: string | null;
  readonly spacesAppUserId?: string | null;
  readonly signingSecretConfigured?: boolean;
  /** Knowledge Base scoping mode. "COLLECTIONS" (default) = per-agent
   *  allowlist via `collections`. "USER" = inherits whatever the calling
   *  user can access in spaces. */
  readonly kbScope?: "COLLECTIONS" | "USER";
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly owner?: {
    readonly id: string;
    readonly name: string;
    readonly email: string;
    readonly googleId?: string | null;
  } | null;
  /** Absent from the default GET /agents light list. Present on full reads. */
  readonly tools?: AgentTool[];
  readonly skills?: AgentSkill[];
  readonly shares?: AgentShare[];
}

export interface Agent extends AgentLight {
  readonly systemPrompt?: string;
  readonly config: Record<string, unknown>;
  readonly spacesAppToken: string | null;
  readonly tools: AgentTool[];
  readonly skills?: AgentSkill[];
  readonly collections?: AgentCollection[];
  readonly shares?: AgentShare[];
}

/** Shown where the server left out run text (task, result, transcript): it is the person's own. */
export const RUN_TEXT_HIDDEN = "Only visible to the person who ran it";

/** A run's task as shown: one this browser didn't open still holds a marker. */
export const runTaskText = <T extends string | null | undefined>(task: T): T | string => (hasAnyMarker(task) ? "Encrypted task" : task);

/** Same for a result in a list cell; the detail views show the sealed placeholder instead. */
export const runResultText = <T extends string | null | undefined>(result: T): T | string => (hasAnyMarker(result) ? "Encrypted result" : result);

const RUN_ERROR_LABELS: Readonly<Record<string, string>> = {
  "session-lock": "Another run held the conversation",
  "no-result": "Ended without a result",
  "model-stall": "The model stopped responding",
  "tool-call-format": "Malformed tool call",
  "unknown-tool": "Called a tool it doesn't have",
  "bad-arguments": "Bad tool arguments",
  "missing-connection": "Integration not connected",
  credentials: "Integration credentials rejected",
  permissions: "Permission denied",
  "wrong-path": "Path or page not found",
  "upstream-down": "Upstream service down",
  timeout: "A call timed out",
  "rate-limit": "Rate limited",
  connection: "Connection dropped",
  "upstream-error": "Upstream error",
  "blocked-by-policy": "Blocked by policy",
  "tool-crash": "A tool crashed",
  "empty-result": "A tool returned nothing",
  "output-recorded-as-error": "Answer recorded as an error",
  "user-cancel": "Cancelled",
  "run-timeout": "Ran out of time",
  "empty-output": "Finished without output",
  "model-refused": "The model provider refused the request",
  "context-unavailable": "Earlier conversation no longer available",
  "shutdown-drain": "Interrupted by a deploy",
  "run-interrupted": "Cut off during a tool call",
  "sandbox-unavailable": "No sandbox available",
  lost: "Lost: nothing reported back",
  orphaned: "Orphaned and cleaned up",
  "not-started": "Never started",
  "conversation-held": "Conversation held by another user",
  other: "Failed",
};

/** A run's error class (or retry reason) in words; an older row's raw text stays as it is. */
export const runErrorText = (error: string): string => RUN_ERROR_LABELS[error] ?? error;

export interface ScheduledJob {
  readonly id: string;
  readonly userId: string;
  readonly agentSlug: string;
  /** Null (with `context`) for anyone but the job's owner: run text is the person's own. */
  readonly task: string | null;
  readonly context: string | null;
  readonly type: "once" | "cron";
  readonly delayMs: number | null;
  readonly cronExpression: string | null;
  readonly maxRuns: number | null;
  readonly runCount: number;
  readonly status: string;
  readonly nextRunAt: string | null;
  readonly lastRunAt: string | null;
  readonly label: string | null;
  /** "whatsapp": set up from a WhatsApp chat, results are texted back to its owner. */
  readonly replyMode: "thread" | "channel" | "whatsapp";
  /** Override target channel for `replyMode = "channel"`. Null = use the
   *  originating `channelId`. Settable from the Scheduled Jobs UI. */
  readonly targetChannelId: string | null;
  /** The Spaces workspace it posts in. */
  readonly workspaceId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ScheduledJobRun {
  readonly id: string;
  readonly scheduledJobId: string;
  readonly sessionId: string | null;
  readonly status: string;
  readonly result: string | null;
  readonly error: string | null;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly createdAt: string;
  readonly scheduledJob?: {
    readonly label: string | null;
    readonly task: string | null;
    readonly cronExpression: string | null;
  };
}
