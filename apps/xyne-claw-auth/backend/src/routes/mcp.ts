import { Router, type NextFunction, type Request, type Response } from "express";
import { AWAKENING_SEND_TOOL } from "../awakening/send-tool.js";
import { errMsg } from "../lib/errors.js";
import { sdlcRunChannelId, withSdlcRunTools } from "../lib/sdlc-run-tools.js";
import crypto from "node:crypto";
import { prisma } from "../db.js";
import { CONFIG } from "../config.js";
import { listToolsForUser, callTool } from "../mcp/runner.js";
import { agentRunRepository } from "../repositories/index.js";
import type { McpToolInfo, McpServerTools } from "../mcp/types.js";
import { hasConnectorDefinition, resolveConnectorDefinition, isWriteToolUnderPolicy } from "../mcp/connector-definitions.js";
import { BITBUCKET_CUSTOM_TOOLS, DEFAULT_BITBUCKET_BASE_URL, handleUploadPrScreenshot, handleGetPrComments, handleGetPrTemplate, handleListPullRequests, buildUpstreamBitbucketCitation } from "../mcp/adapters/bitbucket.js";
import { GITHUB_CUSTOM_TOOLS, handleUploadPrAttachment } from "../mcp/adapters/github.js";
import { GITHUB_INSIGHTS_TOOLS, isGithubInsightsTool, handleGithubInsightsTool } from "../mcp/adapters/github-insights.js";
import { GRAFANA_CUSTOM_TOOLS, handleGrafanaQueryLogs, handleGrafanaListMetrics, handleGrafanaQueryMetrics, handleGrafanaQueryDatabase, buildUpstreamGrafanaCitation, prefixChunk } from "../mcp/adapters/grafana.js";
import { SDLC_TOOL_NAMES, type Citation } from "xyne-claw-shared";
import { SLACK_CUSTOM_TOOLS, handleSlackFindChannel } from "../mcp/adapters/slack.js";
import {
  channelAgentTools,
  findNotifyTarget,
  handleChannelAgentTool,
  isChannelAgentTool,
  NOTIFY_SERVER_TYPE,
  NOTIFY_TOOL,
  NOTIFY_TOOL_NAME,
  notifyUser,
} from "../surfaces/messaging/agent-tools.js";
import { getChannel, isMessagingChannelKey, MESSAGING_CHANNEL_KEYS } from "../surfaces/messaging/plugin.js";
import { POSTMAN_CUSTOM_TOOLS, handleRunMonitor } from "../mcp/adapters/postman.js";
import {
  WEBFETCH_SERVER_TYPE,
  WEBFETCH_SERVER_NAME,
  WEBFETCH_CUSTOM_TOOLS,
  handleWebfetch,
} from "../mcp/adapters/webfetch.js";
import {
  AGENT_INTROSPECT_TOOLS,
  AGENT_INTROSPECT_TOOL_NAMES,
  handleAgentIntrospect,
} from "../mcp/adapters/agent-introspect.js";
import { ORCHESTRATOR_TOOLS, ORCHESTRATOR_TOOL_NAMES } from "../mcp/adapters/orchestrator.js";
import { callBitbucketThrottled } from "../mcp/bitbucket-throttle.js";
import {
  loadEffectiveCredentials,
  isPrivateUserCredential,
  type EffectiveCredentials,
} from "../lib/credentials-loader.js";
import {
  loadSubagentMcpListingEntries,
  type SubagentMcpListingEntry,
} from "../lib/subagent-mcp-listing.js";
import { requireSessionToken } from "../middleware/require-session-token.js";
import { runFor } from "../lib/run-control.js";
import { callerService, requireRuntime, requireService } from "../lib/service-assertion.js";
import { DATA_PLANE_LANE_HEADER, parseLane, withSpacesTransitLane } from "../lib/spaces-transit-lane.js";
import { validateWriteAction } from "../mcp/validators.js";
import {
  loadForSession as loadAttachedContextForSession,
  injectDefaults as injectAttachedContextDefaults,
} from "../mcp/attached-context-injector.js";
import { loadRunScalars } from "../mcp/run-scalars.js";
import { KB_TOOLS, KB_TOOL_NAMES, type KbToolName } from "../mcp/kb-tools.js";
import {
  handleKbListResources,
  handleKbSearch,
  handleKbListFiles,
  handleKbReadFile,
  handleKbGetChunks,
  handleKbSearchWithinDoc,
  type KbHandlerResult,
} from "../mcp/kb-handlers.js";
import { createLogger } from "../logger.js";
import { executeTool as executeGatewayTool } from "../mcpgateway/services/execution.js";
import {
  GATEWAY_KEY_PREFIX,
  gatewayCatalogSource,
  gatewayToolSelectionKey,
  parseGatewayCatalogSource,
  parseGatewayToolSelectionKey,
} from "../mcpgateway/key-format.js";
import { requiresGatewayToolApproval } from "../mcpgateway/tool-approval.js";
import { buildAgentCallProposalFlow, isEmptyToolsSelection, parseToolsConfig, resolveAgentToolsConfig, type AgentToolsConfig } from "xyne-claw-shared";
import { findUnresolvedConfiguredServers, visibleConnectors, type UnresolvedConfiguredServer } from "../lib/connector-access.js";
import { visibleAgentWhereForRunningUser } from "../lib/callable-agent-resolver.js";
import { loadKnownMcpTools } from "../lib/mcp-tool-name-index.js";
import { isClawAdmin } from "../middleware/agent-acl.js";
import { checkProactivityCall, isProactivityRun, SPACES_SERVERS as SPACES_SERVER_TYPES } from "../agent-proactivity/tool-policy.js";
import {
  buildSubagentToolRefs,
  filterMcpServerToolsForAgentConfig,
  isMcpToolAllowedByAgentConfig,
  mcpServerMayServeAgentConfig,
  shouldBypassMcpToolAgentFilter,
  subagentReferencingTool,
  type SubagentToolRefs,
} from "./mcp-agent-tools.js";
import { keywordQueryWords, listTools, searchToolsWithFallback } from "../services/tool-index/index.js";
import { botBearer, getAgentBotAuth, spacesBotUrl, type BotRef } from "../lib/spaces-bot.js";
import { spacesDbAvailable } from "../lib/spaces-db.js";

const log = createLogger("mcp");

function sanitizeForLog(value: unknown): string {
  return String(value).replace(/[\r\n]+/g, " ");
}

const DEFAULT_GATEWAY_TENANT = process.env.ALLOWED_TENANTS?.split(",")
  .map((tenant) => tenant.trim())
  .find((tenant) => tenant.length > 0);
const loggedGlobalServerExclusions = new Set<string>();

// Tools implemented locally by xyne-spaces-app-tools-server.ts (not part of the
// shared Spaces registry it also mounts). On non-automation runs the app-tools
// listing is reduced to exactly these — see the filter in GET /mcp/tools.
// `spaces-send-message` is the legacy alias the server still dispatches.
const APP_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set([
  "ping",
  "apps-send-message",
  "spaces-send-message",
]);

function isStrictAgentToolsEnabled(): boolean {
  return (process.env.MCP_STRICT_AGENT_TOOLS ?? "on").toLowerCase() !== "off";
}

function resolveGatewayTenantForRequest(): string | null {
  // Do not trust caller-provided tenant headers for gateway selection.
  // Gateway tenant context is deployment-scoped for this backend instance.
  return DEFAULT_GATEWAY_TENANT ?? null;
}

async function resolveSessionAgentOrgId(userId: string, spacesAppId?: string): Promise<string | undefined> {
  if (spacesAppId) {
    const agent = await prisma.agent.findUnique({ where: { spacesAppId }, select: { orgId: true } });
    return agent?.orgId;
  }
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { orgId: true } });
  return user?.orgId;
}

type GatewayToolDescriptor = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  method?: string;
  requiresApproval?: boolean;
  isWriteTool?: boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseGatewayServerType(serverType: string): { serviceName: string; backendId?: string } | null {
  const parsed = parseGatewayCatalogSource(serverType);
  if (parsed) return { serviceName: parsed.serviceName, backendId: parsed.backendId };

  if (!serverType.startsWith(GATEWAY_KEY_PREFIX)) return null;
  const raw = serverType.slice(GATEWAY_KEY_PREFIX.length).trim();
  if (!raw) return null;
  const parts = raw.split(":");
  if (parts.length !== 1) return null;
  const [serviceName] = parts;
  if (!serviceName) return null;
  return { serviceName };
}

function humaniseGatewayService(serviceName: string): string {
  return serviceName
    .split(/[-_]/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function gatewayDisplayName(serviceName: string, backendId: string): string {
  return `${humaniseGatewayService(serviceName)} (${backendId})`;
}

function parseGatewayTools(rawTools: unknown): GatewayToolDescriptor[] {
  if (!Array.isArray(rawTools)) return [];
  const parsed: GatewayToolDescriptor[] = [];
  for (const entry of rawTools) {
    if (!isRecord(entry) || typeof entry.name !== "string") continue;
    parsed.push({
      name: entry.name,
      description: typeof entry.description === "string" ? entry.description : "",
      inputSchema: isRecord(entry.inputSchema) ? entry.inputSchema : {},
      ...(typeof entry.method === "string" ? { method: entry.method.toUpperCase() } : {}),
      ...(typeof entry.requiresApproval === "boolean" ? { requiresApproval: entry.requiresApproval } : {}),
      ...(typeof entry.isWriteTool === "boolean" ? { isWriteTool: entry.isWriteTool } : {}),
    });
  }
  return parsed;
}

function formatGatewayExecutionError(
  execution: { error?: string; errorDetail?: unknown },
  serviceName: string,
  toolName: string,
): string {
  const detail = execution.errorDetail;
  if (detail && typeof detail === "object" && !Array.isArray(detail)) {
    const record = detail as Record<string, unknown>;
    const responseMessage = typeof record.responseMessage === "string" ? record.responseMessage.trim() : "";
    if (responseMessage.length > 0) return responseMessage;

    const message = typeof record.message === "string" ? record.message.trim() : "";
    if (message.length > 0) return message;

    const error = typeof record.error === "string" ? record.error.trim() : "";
    if (error.length > 0) return error;
  }

  const directError = typeof execution.error === "string" ? execution.error.trim() : "";
  if (directError.length > 0) return directError;

  return `Gateway execution failed for ${serviceName}/${toolName}`;
}

async function findGatewayToolDescriptor(
  tenantUniqueId: string,
  serviceName: string,
  toolName: string,
  backendId?: string,
): Promise<GatewayToolDescriptor | null> {
  const rows = await prisma.serviceRegistry.findMany({
    where: {
      tenantUniqueId,
      serviceName,
      ...(backendId ? { backendId } : {}),
    },
    select: { tools: true },
  });

  for (const row of rows) {
    const found = parseGatewayTools(row.tools).find((tool) => tool.name === toolName);
    if (found) return found;
  }
  return null;
}

type GatewayConfigEntry = { serviceName: string; backendId?: string };

function parseGatewayConfigEntry(entry: unknown): GatewayConfigEntry | null {
  if (typeof entry !== "string") return null;
  const trimmed = entry.trim();
  if (!trimmed) return null;

  const parsed = parseGatewayCatalogSource(trimmed);
  if (parsed) return { serviceName: parsed.serviceName, backendId: parsed.backendId };

  if (trimmed.startsWith(GATEWAY_KEY_PREFIX)) return null;
  return { serviceName: trimmed };
}

function getEnabledGatewayConfigEntries(config: ReturnType<typeof parseToolsConfig>): GatewayConfigEntry[] {
  return (config?.gateway ?? [])
    .map(parseGatewayConfigEntry)
    .filter((entry): entry is GatewayConfigEntry => entry !== null);
}

function gatewayEntryMatchesBackend(
  entry: GatewayConfigEntry,
  serviceName: string,
  backendId?: string,
): boolean {
  if (entry.serviceName !== serviceName) return false;
  if (!entry.backendId) return true;
  return backendId === entry.backendId;
}

function isGatewayToolEnabledInConfig(
  config: ReturnType<typeof parseToolsConfig>,
  serviceName: string,
  toolName: string,
  backendId?: string,
): boolean {
  if (
    getEnabledGatewayConfigEntries(config).some((entry) =>
      gatewayEntryMatchesBackend(entry, serviceName, backendId),
    )
  ) {
    return true;
  }
  if (!backendId) return false;
  return (config?.direct ?? []).some(
    (entry) => entry === toolName || entry === gatewayToolSelectionKey(serviceName, backendId, toolName),
  );
}

type SessionAgentToolsContext = {
  id: string;
  slug: string;
  delegationTier: string;
  /**
   * The selection this run enforces (resolveAgentToolsConfig): the stored one,
   * `{}` for a standard agent with nothing selected, `undefined` only for an
   * orchestrator with nothing selected (unrestricted).
   */
  toolsConfig: AgentToolsConfig | undefined;
  /** Whether the agent has a saved selection at all (vs. "0 selected"). */
  hasStoredSelection: boolean;
  /**
   * Tool references from the agent's enabled CUSTOM subagent definitions.
   * Strict enforcement must keep these alive even when the agent's own
   * selection omits their servers — the subagent is the intended access path
   * (see buildSubagentToolRefs). Empty when the agent uses no custom subagents.
   */
  subagentToolRefs: SubagentToolRefs[];
};

async function loadSessionAgentToolsContext(
  agentSlug: string | undefined,
  spacesAppId: string | undefined,
  agentOrgId: string | undefined,
): Promise<SessionAgentToolsContext | null> {
  if (!agentSlug && !spacesAppId) return null;
  const agent = spacesAppId
    ? await prisma.agent.findUnique({
        where: { spacesAppId },
        select: { id: true, slug: true, config: true, orgId: true, delegationTier: true },
      })
    : agentSlug && agentOrgId
      ? await prisma.agent.findUnique({
          where: { orgId_slug: { orgId: agentOrgId, slug: agentSlug } },
          select: { id: true, slug: true, config: true, orgId: true, delegationTier: true },
        })
      : null;
  if (!agent) return null;
  const storedConfig = (agent.config as Record<string, unknown> | null | undefined) ?? undefined;
  const toolsConfig = resolveAgentToolsConfig(storedConfig, agent.delegationTier);

  let subagentToolRefs: SubagentToolRefs[] = [];
  const subagentNames = (toolsConfig?.subagents ?? []).filter(
    (name) => typeof name === "string" && name.trim().length > 0,
  );
  if (isStrictAgentToolsEnabled() && subagentNames.length > 0) {
    try {
      const defs = await prisma.subagentDefinition.findMany({
        where: {
          name: { in: subagentNames },
          enabled: true,
          ...(agent.orgId ? { orgId: agent.orgId } : {}),
        },
        select: { name: true, tools: true },
      });
      subagentToolRefs = buildSubagentToolRefs(defs);
    } catch (err) {
      // Fail open on the lookup only: worst case we behave like pre-fix
      // enforcement for this request instead of 500ing the tool listing.
      log.error(`[mcp/tools] failed to load subagent definitions for agent=${agent.slug}:`, err);
    }
  }

  return {
    id: agent.id,
    slug: agent.slug,
    delegationTier: agent.delegationTier,
    toolsConfig,
    hasStoredSelection: (() => {
      const stored = parseToolsConfig(storedConfig);
      return stored !== undefined && !isEmptyToolsSelection(stored);
    })(),
    subagentToolRefs,
  };
}

function logGlobalServerExcludedOnce(sessionId: string, serverName: string, agentSlug: string): void {
  const key = `${sessionId}:${agentSlug}:${serverName}`;
  if (loggedGlobalServerExclusions.has(key)) return;
  loggedGlobalServerExclusions.add(key);
  log.info(`[mcp/tools] global server ${serverName} excluded by agent config agent=${agentSlug}`);
}

async function isToolAllowedForSessionAgent(
  agentSlug: string | undefined,
  spacesAppId: string | undefined,
  agentOrgId: string | undefined,
  userId: string,
  serverType: string,
  toolName: string,
): Promise<boolean> {
  if (!agentSlug && !spacesAppId) {
    return true;
  }
  const sessionAgent = spacesAppId
    ? await prisma.agent.findUnique({ where: { spacesAppId }, select: { id: true, config: true } })
    : agentSlug && agentOrgId
      ? await prisma.agent.findUnique({
          where: { orgId_slug: { orgId: agentOrgId, slug: agentSlug } },
          select: { id: true, config: true },
        })
      : null;

  const gatewayTarget = parseGatewayServerType(serverType);
  if (gatewayTarget) {
    const config = parseToolsConfig(
      (sessionAgent?.config as Record<string, unknown> | null | undefined) ?? undefined,
    );
    return isGatewayToolEnabledInConfig(config, gatewayTarget.serviceName, toolName, gatewayTarget.backendId);
  }

  const agentConn = await prisma.agentMcpConnection.findFirst({
    where: {
      ...(sessionAgent?.id ? { agentId: sessionAgent.id } : { agent: { id: "__missing_session_agent__" } }),
      mcpServer: { type: serverType },
    },
    select: { id: true },
  });
  if (agentConn) {
    return true;
  }

  const effective = await loadEffectiveCredentialsWithSpacesFallback(
    userId,
    serverType,
    agentSlug,
    agentOrgId,
  );
  return effective !== null;
}

async function resolveServerNameForMcpCall(serverType: string, backendId?: string): Promise<string> {
  if (serverType === WEBFETCH_SERVER_TYPE) return WEBFETCH_SERVER_NAME;

  const gatewayTarget = parseGatewayServerType(serverType);
  if (gatewayTarget) {
    const effectiveBackendId = gatewayTarget.backendId ?? backendId;
    return effectiveBackendId ? `${gatewayTarget.serviceName}/${effectiveBackendId}` : serverType;
  }

  if (serverType === "xyne-spaces") {
    const server = await prisma.mcpServer.findUnique({ where: { type: serverType }, select: { name: true } });
    return server?.name ?? "Xyne Spaces";
  }

  const server = await prisma.mcpServer.findUnique({ where: { type: serverType }, select: { name: true } });
  return server?.name ?? serverType;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.keys(record)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = canonicalize(record[key]);
        return acc;
      }, {});
  }
  return value;
}

export function canonicalActionPayload(action: Record<string, unknown>): string {
  return JSON.stringify(canonicalize(action));
}

function hmac(key: string | Buffer, payload: string): string {
  return crypto.createHmac("sha256", key).update(payload).digest("hex");
}

export function signAction(action: Record<string, unknown>): string {
  return hmac(CONFIG.actionSigningKey, canonicalActionPayload(action));
}

export type WriteActionCore = {
  serverType: string;
  tool: string;
  params: Record<string, unknown>;
  userId: string;
  subagentId?: string;
};

/** The fields a pending write action's HMAC covers — mint and every verifier
 *  build it here. `subagentId` is bound only when a subagent's own credential
 *  decided the call (EffectiveCredentials.viaSubagent): approval re-resolves
 *  that identity from it, so it must be tamper-proof, and a surface that drops
 *  it then fails verification instead of running on the parent's account.
 *  Every other action keeps the four-field payload it was always signed over. */
export function writeActionPayload(action: {
  serverType: string;
  tool: string;
  params: Record<string, unknown>;
  userId: string;
  subagentId?: unknown;
}): WriteActionCore {
  return {
    serverType: action.serverType,
    tool: action.tool,
    params: action.params,
    userId: action.userId,
    ...(typeof action.subagentId === "string" && action.subagentId ? { subagentId: action.subagentId } : {}),
  };
}

function candidateSignatures(action: Record<string, unknown>): string[] {
  const canonical = canonicalActionPayload(action);
  const raw = JSON.stringify(action);
  const payloads = canonical === raw ? [canonical] : [canonical, raw];
  const keys = [CONFIG.actionSigningKey, CONFIG.legacyActionSigningKey].filter((k) => Boolean(k));
  return keys.flatMap((key) => payloads.map((payload) => hmac(key, payload)));
}

function matchesAny(action: Record<string, unknown>, signature: string): boolean {
  const given = Buffer.from(signature, "hex");
  return candidateSignatures(action).some((candidate) => {
    const current = Buffer.from(candidate, "hex");
    return current.length === given.length && crypto.timingSafeEqual(current, given);
  });
}

/**
 * Grafana-family connector? The custom Grafana tools (esp. grafana-query-database,
 * the only one that executes SQL against a ClickHouse/Postgres/etc. datasource
 * via /api/ds/query) historically attached ONLY to type "grafana". But a deploy
 * can register additional Grafana instances under their own type (e.g.
 * "grafana-hyperswitch-india"), which then got the base mcp-grafana toolkit
 * (dashboards/Loki/Prometheus) but NOT the SQL-query tool — so ClickHouse queries
 * silently failed for those agents. Treat every grafana-prefixed type as a
 * Grafana instance; each runs the custom tools against its OWN credentials
 * (resolved per-serverType in the call handler).
 */
function isGrafanaFamilyType(serverType: string): boolean {
  return serverType === "grafana" || serverType.startsWith("grafana-");
}

async function postAgentCallProposal(
  params: Record<string, unknown>,
  context: {
    userId: string;
    sessionId: string;
    agentSlug?: string;
    spacesAppId?: string;
    orgId?: string;
  },
): Promise<string> {
  const targetSlug = String(params["agentSlug"] ?? "").trim();
  const task = String(params["task"] ?? "").trim();
  const why = String(params["why"] ?? "").trim();
  if (!targetSlug || !task || !why) {
    return "propose-agent-call failed: agentSlug, task, and why are required.";
  }
  if (!context.orgId) {
    return "propose-agent-call failed: agent org context is unavailable.";
  }

  const { getSession } = await import("./webhook.js");
  const runContext = await getSession(context.sessionId);
  const fallbackRun = runContext
    ? null
    : await agentRunRepository.findBySessionId(context.sessionId).catch(() => null);
  const conversationId = runContext?.conversationId ?? fallbackRun?.conversationId ?? undefined;
  const channelId = runContext?.channelId ?? fallbackRun?.channelId ?? undefined;
  if (!conversationId || !channelId) {
    return "propose-agent-call failed: current Spaces conversation/channel context is unavailable.";
  }

  const proposer = context.spacesAppId
    ? await prisma.agent.findUnique({ where: { spacesAppId: context.spacesAppId } })
    : context.agentSlug
      ? await prisma.agent.findUnique({
          where: { orgId_slug: { orgId: context.orgId, slug: context.agentSlug } },
        })
      : null;
  const proposerBot: BotRef | null = proposer
    ? { clawAgentId: proposer.id, workspaceId: runContext?.bot?.workspaceId ?? null }
    : null;
  const proposerAuth = proposerBot ? await getAgentBotAuth(proposerBot.clawAgentId, proposerBot.workspaceId) : null;
  if (!proposer || !proposerBot || !proposerAuth) {
    return "propose-agent-call failed: running agent cannot post in this Spaces workspace.";
  }
  if (proposer.slug === targetSlug) {
    return "propose-agent-call failed: an agent cannot propose calling itself.";
  }

  const target = await prisma.agent.findFirst({
    where: {
      orgId: context.orgId,
      slug: targetSlug,
      enabled: true,
      ...visibleAgentWhereForRunningUser(context.userId, await isClawAdmin(context.userId)),
    },
    select: { slug: true, name: true },
  });
  if (!target) {
    return `propose-agent-call failed: target agent "${targetSlug}" was not found or is not visible to the running user.`;
  }

  const actionPayload = {
    actionType: "agent-call",
    targetAgentSlug: target.slug,
    task,
    proposerAgentSlug: proposer.slug,
    conversationId,
  };
  const flow = buildAgentCallProposalFlow({
    proposerAgentSlug: proposer.slug,
    proposerAgentName: proposer.name,
    targetAgentSlug: target.slug,
    targetAgentName: target.name,
    task,
    why,
    conversationId,
    channelId,
    signature: signAction(actionPayload),
  });
  flow.data = { ...(flow.data ?? {}), ...(proposer.spacesAppId ? { spacesAppId: proposer.spacesAppId } : {}) };

  const postRes = await fetch(spacesBotUrl("/chat/postMessage"), {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await botBearer(proposerBot)}` },
    body: JSON.stringify({
      channelId,
      conversationId,
      flow,
      userId: proposerAuth.botUserId,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!postRes.ok) {
    const body = await postRes.text().catch(() => "");
    return `propose-agent-call failed: could not post proposal card (${postRes.status}: ${body.slice(0, 200)})`;
  }

  return `Proposal card posted for ${target.name}. The user decides now; do NOT call propose-agent-call again for the same task.`;
}

type EnforcementLogType = "user" | "global" | "virtual";

/** A connector candidate in the tool-resolution list (user/global/agent). */
type ListEntry = {
  type: "agent" | "user" | "global";
  serverType: string;
  serverName: string;
  enforcementType?: EnforcementLogType;
};

function enforcementLogTypeForEntry(entry: ListEntry): EnforcementLogType {
  if (entry.enforcementType) return entry.enforcementType;
  return entry.type === "global" ? "global" : "user";
}

function serverToolsKey(serverType: string, serverName: string): string {
  return `${serverType}\u0000${serverName}`;
}

// Under the app-mode swap, xyne-spaces-app-tools stands in for xyne-spaces, so the agent's
// xyne-spaces grants decide which of its tools are listed (prefilter and enforcement alike).
const APP_SWAP_CONFIGURED_AS: ReadonlyMap<string, string> = new Map([["xyne-spaces-app-tools", "xyne-spaces"]]);

async function serverTypesAgentCannotUse(
  entries: ListEntry[],
  userId: string,
  config: AgentToolsConfig | undefined,
  sessionAgentTools: { slug: string; subagentToolRefs: SubagentToolRefs[] } | null | undefined,
  configuredAs: ReadonlyMap<string, string> = new Map(),
): Promise<Set<string>> {
  const skipped = new Set<string>();
  if (!config || !sessionAgentTools) return skipped;
  const known = await loadKnownMcpTools(userId, [...new Set(entries.map((e) => e.serverType))]);
  for (const entry of entries) {
    if (CUSTOM_TOOL_INJECTIONS.some((inj) => inj.match(entry.serverType))) continue;
    const mayServe = (serverType: string, serverName: string) =>
      mcpServerMayServeAgentConfig({
        config,
        serverType,
        serverName,
        knownTools: known.get(entry.serverType) ?? null,
        parseGatewayServerType,
        subagentRefs: sessionAgentTools.subagentToolRefs,
      });
    const alias = configuredAs.get(entry.serverType);
    const keep = mayServe(entry.serverType, entry.serverName) || (!!alias && mayServe(alias, alias));
    if (!keep) skipped.add(entry.serverType);
  }
  return skipped;
}

function enforceMcpToolsListing(
  data: McpServerTools[],
  config: AgentToolsConfig,
  agentSlug: string,
  entryTypes: Map<string, EnforcementLogType>,
  subagentRefs: SubagentToolRefs[] = [],
  // Server types checked against the agent config as another type: under the app-mode
  // swap, xyne-spaces-app-tools stands in for xyne-spaces, so the agent's xyne-spaces
  // grants decide which of its tools are listed.
  configuredAs: ReadonlyMap<string, string> = new Map(),
): McpServerTools[] {
  let kept = 0;
  let dropped = 0;
  const enforced: McpServerTools[] = [];

  for (const serverTools of data) {
    if (shouldBypassMcpToolAgentFilter(serverTools.serverType)) {
      enforced.push(serverTools);
      kept += 1;
      continue;
    }

    const alias = configuredAs.get(serverTools.serverType);
    const retainedForSubagents = new Set<string>();
    const aliasFiltered = alias
      ? filterMcpServerToolsForAgentConfig(
          { ...serverTools, serverType: alias, serverName: alias },
          config,
          parseGatewayServerType,
          subagentRefs,
          retainedForSubagents,
        )
      : null;
    const filtered = aliasFiltered
      ? { ...aliasFiltered, serverType: serverTools.serverType, serverName: serverTools.serverName }
      : filterMcpServerToolsForAgentConfig(
          serverTools,
          config,
          parseGatewayServerType,
          subagentRefs,
          retainedForSubagents,
        );
    if (!filtered) {
      dropped += 1;
      const type =
        entryTypes.get(serverToolsKey(serverTools.serverType, serverTools.serverName)) ??
        entryTypes.get(serverTools.serverType) ??
        "virtual";
      log.info(
        `[mcp/tools] enforced-drop server=${serverTools.serverName} type=${type} tools=${serverTools.tools.length} agent=${agentSlug}`,
      );
      continue;
    }

    if (retainedForSubagents.size > 0) {
      log.info(
        `[mcp/tools] retained server=${serverTools.serverName} tools=${filtered.tools.length} for subagents=[${[...retainedForSubagents].join(",")}] agent=${agentSlug}`,
      );
    }

    kept += 1;
    enforced.push(filtered);
  }

  log.info(`[mcp/tools] enforcement agent=${agentSlug} kept=${kept} dropped=${dropped}`);
  return enforced;
}

/**
 * Custom HTTP tools that augment (or stand in for) an upstream MCP server's
 * toolset. Each is appended to the matching server's listed tools so the agent
 * can see them; the actual execution is intercepted locally in /mcp/call.
 *
 * `createIfMissing`: when the connector is in the resolution list but absent
 * from `data` (its MCP-list spawn failed), synthesize a bare server entry so
 * the custom tools still surface — they hit their API directly and don't need
 * the upstream MCP server. Grafana and Slack rely on this (the Slack resolver
 * and Grafana's SQL/HTTP tools work even when the uvx/token spawn fails).
 */
const CUSTOM_TOOL_INJECTIONS: ReadonlyArray<{
  match: (serverType: string) => boolean;
  tools: McpToolInfo[];
  createIfMissing: boolean;
}> = [
  { match: (t) => t === "bitbucket", tools: BITBUCKET_CUSTOM_TOOLS, createIfMissing: false },
  // upload-pr-attachment and the growth tools hit GitHub's REST/GraphQL APIs
  // directly, so they work even when the upstream github MCP server fails to
  // spawn.
  { match: (t) => t === "github", tools: [...GITHUB_CUSTOM_TOOLS, ...GITHUB_INSIGHTS_TOOLS], createIfMissing: true },
  { match: (t) => t === "postman", tools: POSTMAN_CUSTOM_TOOLS, createIfMissing: false },
  { match: (t) => t === "slack", tools: SLACK_CUSTOM_TOOLS, createIfMissing: true },
  // Messaging channels (WhatsApp over Baileys, WhatsApp Cloud API, …): fully
  // virtual — no upstream MCP server, every tool executes in claw-auth against
  // the account's connection. A getter, not a value: the list depends on the
  // channel plugin's capabilities, and plugins register at boot, after this
  // module loads — computed here it saw no plugin, so only the
  // capability-free send tool was ever offered.
  ...MESSAGING_CHANNEL_KEYS.map((key) => ({
    match: (t: string) => t === key,
    get tools() {
      return channelAgentTools(key);
    },
    createIfMissing: true,
  })),
  // "Message me on WhatsApp" for runs that did not start in a chat — granted
  // per run only when the user can be reached (canNotifyOnWhatsApp below).
  { match: (t) => t === NOTIFY_SERVER_TYPE, tools: [NOTIFY_TOOL], createIfMissing: true },
  { match: isGrafanaFamilyType, tools: GRAFANA_CUSTOM_TOOLS, createIfMissing: true },
];

/**
 * Whether this run gets the WhatsApp notify tool: it did not start in a chat
 * (those reply with the channel's own send tool) and its user has a WhatsApp
 * to be reached on. Shared by the listing, the call gate and start-run's
 * forwarded config, so the three can never disagree.
 */
export async function canNotifyOnWhatsApp(
  userId: string | undefined,
  runCtx: { channelDelivery?: unknown; agentOrgId?: string | null | undefined } | null | undefined,
): Promise<boolean> {
  if (!userId || runCtx?.channelDelivery) return false;
  return (await findNotifyTarget(userId, runCtx?.agentOrgId ?? null).catch(() => null)) !== null;
}

/**
 * Append each injection's custom tools to every matching server in `data`,
 * deduping by tool name. Servers matched from the resolution list (`entries`)
 * but missing from `data` are synthesized when the injection opts in via
 * createIfMissing. Mutates `data` in place.
 */
function injectCustomTools(data: McpServerTools[], entries: ListEntry[]): void {
  for (const inj of CUSTOM_TOOL_INJECTIONS) {
    const matchedTypes = new Set<string>();
    for (const e of entries) if (inj.match(e.serverType)) matchedTypes.add(e.serverType);
    for (const s of data) if (inj.match(s.serverType)) matchedTypes.add(s.serverType);

    for (const serverType of matchedTypes) {
      let server = data.find((s) => s.serverType === serverType);
      if (!server) {
        if (!inj.createIfMissing) continue;
        const entry = entries.find((e) => e.serverType === serverType);
        server = { serverType, serverName: entry?.serverName ?? serverType, tools: [], writeTools: [] };
        data.push(server);
      }
      const have = new Set(server.tools.map((t) => t.name));
      for (const t of inj.tools) {
        if (!have.has(t.name)) server.tools.push(t);
      }
    }
  }
}

/**
 * Fallback credentials for xyne-spaces when no userMcpConnection exists: the
 * agent's bot (a 10-minute bot token, "app" mode → /api/claw-agents/bot/*).
 * The agent comes from the run's session when known; otherwise from the legacy
 * bot-user column. No stored token is used.
 */
async function getAppTokenCredentials(
  userId: string,
  runCtx?: { bot?: BotRef | undefined; agentId?: string | undefined } | null,
): Promise<Record<string, unknown> | null> {
  let ref: BotRef | null = runCtx?.bot ?? (runCtx?.agentId ? { clawAgentId: runCtx.agentId, workspaceId: null } : null);
  if (!ref) {
    const agent = await prisma.agent.findFirst({ where: { spacesAppUserId: userId }, select: { id: true } });
    if (agent) ref = { clawAgentId: agent.id, workspaceId: null };
  }
  if (!ref) return null;
  const auth = await getAgentBotAuth(ref.clawAgentId, ref.workspaceId);
  if (!auth) return null;
  return {
    url: CONFIG.spacesBackendUrl,
    token: auth.token,
    authMode: "app",
    userId: auth.botUserId,
    workspaceId: auth.workspaceId,
  };
}

/**
 * Wrapper around loadEffectiveCredentials that adds the xyne-spaces app-token
 * fallback. Keeps the same return shape so callers can swap it in seamlessly.
 */
async function loadSlackSurfaceCredentials(
  sessionId: string | undefined,
): Promise<EffectiveCredentials | null> {
  if (!sessionId) return null;

  const { getSession } = await import("./webhook.js");
  const runCtx = await getSession(sessionId).catch(() => null);
  const delivery = runCtx?.slackDelivery;
  if (!delivery?.surfaceAgentId || !delivery.teamId) return null;

  const { agentBotToken, connectedSurfaceBotToken } = await import("../surfaces/slack/delivery.js");
  const botToken = delivery.connectedSurfaceId
    ? await connectedSurfaceBotToken(delivery.connectedSurfaceId).catch(() => null)
    : await agentBotToken(delivery.surfaceAgentId, delivery.teamId).catch(() => null);
  if (!botToken) return null;

  return {
    credentials: { botToken, teamId: delivery.teamId },
    source: "agent",
    connectionId: `slack-surface:${delivery.connectedSurfaceId ?? delivery.surfaceAgentId}:${delivery.teamId}`,
    isUserOwned: false,
  };
}

/**
 * Add a tool to the agent's `direct` allowlist for THIS run only.
 *
 * `apps-send-message` never appears in the agent tool picker (it acts as the
 * bot identity, so it is deliberately not offered for interactive runs), which
 * means a strict `tools.direct` allowlist always excludes it. For an AWAKENED
 * run that is fatal rather than merely restrictive: nobody is in a thread to
 * receive the agent's final answer, so this tool is the ONLY way it can speak.
 * Without it the agent reasons correctly, decides to reply, finds no tool, and
 * says nothing — the whole feature is inert. (Observed live 2026-08-25.)
 *
 * Per-run and in-memory: the stored agent config is untouched, and interactive
 * runs of the same agent are unaffected.
 */
function withDirectTool(config: AgentToolsConfig, toolName: string): AgentToolsConfig {
  const direct = Array.isArray(config.direct)
    ? config.direct.filter((value): value is string => typeof value === "string")
    : [];
  if (direct.includes(toolName)) return config;
  return { ...config, direct: [...direct, toolName] };
}

function withSubagent(config: AgentToolsConfig, subagentName: string): AgentToolsConfig {
  const subagents = Array.isArray(config.subagents)
    ? config.subagents.filter((value): value is string => typeof value === "string")
    : [];
  if (subagents.includes(subagentName)) return config;
  return { ...config, subagents: [...subagents, subagentName] };
}

/**
 * Mirror per-run surface tool injection at the claw-auth enforcement boundary.
 * MCP listing/call routes load the agent's stored config, not the agentConfig
 * override forwarded to claw, so without this a surface-default virtual group
 * is created and then immediately filtered back out.
 */
export async function withSurfaceDefaultToolsConfig(
  config: AgentToolsConfig | undefined,
  sessionId: string,
  sessionSpacesAppId?: string,
  sessionUserId?: string,
): Promise<AgentToolsConfig | undefined> {
  if (!config) return undefined;

  const { getSession } = await import("./webhook.js");
  const runCtx = await getSession(sessionId).catch(() => null);

  let effective = config;
  if (runCtx?.slackDelivery?.surfaceAgentId && runCtx.slackDelivery.teamId) {
    effective = withSubagent(effective, "slack");
  }
  if (runCtx?.channelDelivery) {
    effective = withSubagent(effective, runCtx.channelDelivery.channel);
  }

  // Spaces-originated runs already carry the agent's Spaces app/user context in
  // the session and credential fallback. Give those runs the Spaces subagent by
  // default, matching Slack's surface-default injection, without mutating the
  // stored agent config or granting Spaces tools to API/chat runs. Scheduled
  // jobs post their result into a Spaces channel, so a scheduled run that
  // carries Spaces app context counts as a Spaces surface too and gets the same
  // default (a non-Spaces scheduled run, lacking that context, does not).
  const hasSpacesContext = !!runCtx?.spacesAppId && !!runCtx?.spacesAppUserId && !runCtx?.slackDelivery && !runCtx?.channelDelivery;
  // The run-context (`getSession`) can come back empty or partial at tool-list
  // time — a Redis miss or a race — and that silently strips a Spaces-app
  // agent's Spaces tools (prod 2026-08-24: agent `xyne` kept only its hand-
  // listed read tools, every write tool + the app-tools server dropped). The
  // AUTHENTICATED session's own `spacesAppId` is an authoritative signal that
  // this run belongs to a Spaces app, independent of the run-context. Trust it
  // as a Spaces surface unless the run is explicitly a non-Spaces one (Slack
  // delivery, or an explicit api/chat trigger) — so the fallback fixes the
  // empty-run-context case without granting Spaces tools to true API/chat runs.
  const sessionIsSpacesApp =
    !!sessionSpacesAppId &&
    !runCtx?.slackDelivery &&
    !runCtx?.channelDelivery &&
    runCtx?.triggerSource !== "api" &&
    runCtx?.triggerSource !== "chat";
  const isSpacesSurface =
    runCtx?.triggerSource === "spaces" ||
    runCtx?.triggerSource === "automation" ||
    runCtx?.isAutomation === true ||
    (runCtx?.triggerSource === "scheduled" && hasSpacesContext) ||
    (runCtx?.triggerSource == null && hasSpacesContext) ||
    sessionIsSpacesApp;
  if (isSpacesSurface) {
    if (!hasSpacesContext && sessionIsSpacesApp && runCtx?.triggerSource == null) {
      log.info(`[mcp/tools] spaces default injected from session spacesAppId (run-context absent) app=${sessionSpacesAppId}`);
    }
    effective = withSubagent(effective, "spaces");
  }

  // An awakened run (heartbeat / reflex) has no thread its answer is posted
  // into, so the bot-identity send tool is its only voice. Grant it for this
  // run regardless of the agent's stored allowlist; the write POLICY
  // (observe / reply / act, plus shadow) still governs whether the call is
  // permitted — see awakening/write-policy.ts, enforced at /mcp/call.
  if (runCtx?.triggerSource === "heartbeat" || runCtx?.triggerSource === "reflex") {
    effective = withDirectTool(effective, AWAKENING_SEND_TOOL);
  }

  // A run that can reach its user on WhatsApp may message them there.
  if (await canNotifyOnWhatsApp(sessionUserId, runCtx)) {
    effective = withDirectTool(effective, NOTIFY_TOOL_NAME);
  }

  // A run in an SDLC hub gets the SDLC tools; start-run adds the same ones to the config claw filters by.
  return withSdlcRunTools(effective, sessionId);
}

async function loadEffectiveCredentialsWithSpacesFallback(
  userId: string,
  serverType: string,
  agentSlug?: string,
  agentOrgId?: string,
  sessionId?: string,
  // SubagentDefinition.id forwarded from the /mcp/call body when the tool
  // call originates from a subagent's nested run. Threaded into the resolver
  // so a SubagentMcpConnection can pin (and, when non-overridable, force) the
  // credential identity above the agent/user/global cascade.
  subagentId?: string,
): Promise<EffectiveCredentials | null> {
  // A Slack-surface run must use the bot installed in the workspace that
  // dispatched it. Do this before user/agent/global credential resolution so
  // an unrelated personal Slack connection cannot cross workspace boundaries.
  if (serverType === "slack") {
    const surface = await loadSlackSurfaceCredentials(sessionId);
    if (surface) return surface;
  }

  const effective = await loadEffectiveCredentials(userId, serverType, agentSlug, undefined, agentOrgId, subagentId);
  if (effective) return effective;

  if (serverType === "xyne-spaces") {
    const appCreds = await getAppTokenCredentials(
      userId,
      sessionId ? await (await import("./webhook.js")).getSession(sessionId).catch(() => null) : null,
    );
    if (appCreds) {
      // App-token creds are the agent's Spaces app token. Mark as user-sourced
      // for type compatibility; xyne-spaces is ambient, so isPrivateUserCredential
      // still returns false and the run won't be hidden from other admins.
      return {
        credentials: appCreds,
        source: "user",
        connectionId: `app-token:xyne-spaces:${userId}`,
        isUserOwned: true,
      };
    }
  }

  return null;
}

export function verifyActionSignature(action: Record<string, unknown>, signature: string): boolean {
  try {
    return matchesAny(action, signature);
  } catch {
    return false;
  }
}

export function verifyActionSignatureAny(
  actions: readonly Record<string, unknown>[],
  signature: string,
): boolean {
  try {
    return actions.some((action) => matchesAny(action, signature));
  } catch {
    return false;
  }
}

/**
 * Who may call what under /:sessionId/mcp. A tool call (/call) runs only through the data
 * plane, so its result never reaches the runtime; the data plane may call nothing else here.
 * Listing, catalog and the rest stay with the runtime (and claw-auth itself).
 */
function mcpCallerGate(req: Request, res: Response, next: NextFunction): void {
  const caller = callerService(req);
  const isCall = req.path === "/call";
  if (isCall ? caller === "xyne-claw-data-plane" : caller !== "xyne-claw-data-plane") {
    next();
    return;
  }
  log.warn(`[mcp] ${caller ?? "unknown"} may not call ${req.method} ${req.originalUrl ?? req.path}`);
  res.status(403).json({ success: false, error: isCall ? "MCP tool calls go through the data plane" : "Not allowed for this caller" });
}

const router = Router();

// Scope the Bearer gate to the subpaths this router actually serves
// (/:sessionId/mcp/* and /:sessionId/actions/*). A bare "/:sessionId" prefix
// SHADOWED every other route under /sessions/:id — most damagingly
// POST /sessions/:id/result in run.ts (the handoff/result callback fallback),
// which 401'd "Bearer token required" on every delivery: claw callbacks send
// a service assertion + x-session-token, never a Bearer. Found 2026-07-16 when a drain
// dropped ~50 handoff callbacks; the route had never worked.
router.use("/:sessionId/mcp", requireService("xyne-claw", "xyne-claw-auth", "xyne-claw-data-plane"), mcpCallerGate, requireSessionToken);
router.use("/:sessionId/actions", requireRuntime, requireSessionToken);

/**
 * Every server this session has a credential path to, in resolution order —
 * the candidates `/mcp/tools` lists and the set tool search reports as
 * "connected". Built before agent-selection enforcement, so it answers "can this
 * user/agent reach it", not "is the agent granted it".
 */
/**
 * Whether this session's Spaces calls are served in app mode, by xyne-spaces-app-tools
 * acting as the agent's bot instead of the user's xyne-spaces server: automation runs.
 * Others reach Spaces as the user, through the agent's on-behalf-of token.
 * The swap applies only when the bot's app token resolves AND the app-tools server row
 * exists — otherwise it would strip Spaces access and silently break the run.
 * Shared by the listing and by /mcp/call + /actions/sign, which route the runner's
 * xyne-spaces calls back to app-tools for the same session.
 */
async function resolveAppModeSwap(
  userId: string,
  sessionId: string,
  spacesAppId: string | undefined,
): Promise<{
  swap: boolean;
  useAppMode: boolean;
  appUserId: string;
  hasAppCreds: boolean;
  hasAppToolsRow: boolean;
  runCtx: Awaited<ReturnType<typeof import("./webhook.js").getSession>> | null;
}> {
  const { getSession } = await import("./webhook.js");
  const runCtx = await getSession(sessionId).catch(() => null);
  const isAutomationRun =
    runCtx?.isAutomation === true ||
    runCtx?.resolveMentions === true ||
    !!runCtx?.externalResultCallback;
  const useAppMode = isAutomationRun;
  if (!useAppMode) {
    return { swap: false, useAppMode, appUserId: userId, hasAppCreds: false, hasAppToolsRow: false, runCtx };
  }
  // A listing without a run context (e.g. after the session's run entry expired) still
  // knows the agent from the session's spacesAppId; its bot is the app user to act as.
  const appUserId =
    runCtx?.spacesAppUserId ||
    (spacesAppId
      ? (await prisma.agent.findUnique({ where: { spacesAppId }, select: { spacesAppUserId: true } }))
          ?.spacesAppUserId
      : null) ||
    userId;
  const hasAppCreds = !!(await getAppTokenCredentials(appUserId, runCtx));
  const hasAppToolsRow = !!(await prisma.mcpServer.findUnique({ where: { type: "xyne-spaces-app-tools" } }));
  return { swap: hasAppCreds && hasAppToolsRow, useAppMode, appUserId, hasAppCreds, hasAppToolsRow, runCtx };
}

/** The server that serves `serverType` for this session: app-tools for xyne-spaces under the swap. */
async function backingServerType(
  serverType: string,
  userId: string,
  sessionId: string,
  spacesAppId: string | undefined,
): Promise<string> {
  if (serverType !== "xyne-spaces") return serverType;
  return (await resolveAppModeSwap(userId, sessionId, spacesAppId)).swap ? "xyne-spaces-app-tools" : serverType;
}

async function buildMcpResolutionEntries(args: {
  userId: string;
  sessionId: string;
  agentSlug: string | undefined;
  spacesAppId: string | undefined;
  sessionAgentTools: SessionAgentToolsContext | null;
}): Promise<{
  entries: ListEntry[];
  automationAppSwap: boolean;
  runCtx: Awaited<ReturnType<typeof import("./webhook.js").getSession>> | null;
}> {
  const { userId, sessionId, agentSlug, spacesAppId, sessionAgentTools } = args;
  // User connections + global-fallback servers (servers with allowGlobalFallback
  // = true AND a global cred row, where this user has NO personal connection).
  // Resolve as the union: the user gets to call tools for any server they
  // have credentials for, whether their own or admin-shared.
  const userConnections = await prisma.userMcpConnection.findMany({
    where: { userId },
    include: { mcpServer: true },
  });
  const userServerIds = new Set(userConnections.map((c) => c.mcpServerId));

  const globalServers = await prisma.mcpServer.findMany({
    where: {
      allowGlobalFallback: true,
      // Org-scoped global creds: ANY row (org override or NULL-org default)
      // makes the server listable; the loader picks the right row at call
      // time (org override first, default second).
      globalCredentials: { some: {} },
      id: { notIn: Array.from(userServerIds) },
    },
  });

  const entries: ListEntry[] = [
    ...userConnections.map((c) => ({
      type: "user" as const,
      serverType: c.mcpServer.type,
      serverName: c.mcpServer.name,
    })),
    ...globalServers.map((s) => ({ type: "global" as const, serverType: s.type, serverName: s.name })),
  ];

  // Add MCPs the agent has pinned (only when this session is running an
  // agent). Agent-pinned servers get added with type=agent and prepended
  // to the resolution list so the resolver picks them first. If the user
  // also has a connection for the same type, we still add the agent
  // entry but the dedupe below keeps the agent one (it's pre-pended
  // before user/global of the same type).
  if (agentSlug || spacesAppId) {
    const agentConns = await prisma.agentMcpConnection.findMany({
      where: sessionAgentTools?.id
        ? { agentId: sessionAgentTools.id }
        : { agent: { id: "__missing_session_agent__" } },
      include: { mcpServer: true },
    });
    for (const c of agentConns) {
      const alreadyListed = entries.some((e) => e.serverType === c.mcpServer.type);
      if (!alreadyListed) {
        entries.unshift({ type: "agent", serverType: c.mcpServer.type, serverName: c.mcpServer.name });
      }
    }
  }

  // ── Automation app-mode Spaces (decided HERE, at entry build) ──────────
  // Automation (app-user) runs get Spaces served in APP MODE: the
  // xyne-spaces-app-tools server (full registry, app token, see
  // xyne-spaces-app-tools-server.ts) replaces the user xyne-spaces server.
  // The decision is made once, where server entries are assembled — not by
  // splicing the listing afterwards. `isAutomation` is the explicit dispatch
  // flag; resolveMentions/externalResultCallback is the legacy proxy kept
  // for sessions dispatched before the flag existed.
  const appMode = await resolveAppModeSwap(userId, sessionId, spacesAppId);
  const { runCtx, appUserId } = appMode;
  const automationAppSwap = appMode.swap;
  if (appMode.useAppMode) {
    if (automationAppSwap) {
      let dropped = 0;
      for (let i = entries.length - 1; i >= 0; i--) {
        if (entries[i]!.serverType === "xyne-spaces") {
          entries.splice(i, 1);
          dropped++;
        }
      }
      log.info(
        `[mcp/tools] automation app-mode: xyne-spaces-app-tools serves Spaces for userId=${userId} ` +
        `(dropped ${dropped} xyne-spaces entr${dropped === 1 ? "y" : "ies"})`,
      );
    } else {
      log.warn(
        `[mcp/tools] automation app-mode SKIPPED for userId=${userId} appUserId=${appUserId === userId ? "none" : appUserId}: ` +
        `appCreds=${appMode.hasAppCreds} appToolsRow=${appMode.hasAppToolsRow}. ` +
        "Keeping xyne-spaces user MCP to avoid stripping Spaces access. " +
        "If this is an automation run, the agent's app is likely not installed / app token missing.",
      );
    }
  }

  // Virtual xyne-spaces entry: when claw-auth can call Spaces (its service key
  // is set) the user can use Spaces tools without ever clicking "Connect" —
  // the run's agent acts for them with an on-behalf-of agent token. Only add when there's
  // no existing user/global row for xyne-spaces (else we'd duplicate).
  // Skipped under the automation app-mode swap — Spaces is served by
  // xyne-spaces-app-tools for those runs.
  const hasSpacesEntry = entries.some((e) => e.serverType === "xyne-spaces");
  if (!hasSpacesEntry && !automationAppSwap && spacesDbAvailable()) {
    const spacesServer = await prisma.mcpServer.findUnique({ where: { type: "xyne-spaces" } });
    log.info(`[mcp/tools] spaces virtual-entry check: mcpServerRow=${!!spacesServer}`);
    if (spacesServer) {
      entries.push({
        type: "user",
        serverType: "xyne-spaces",
        serverName: spacesServer.name,
        enforcementType: "virtual",
      });
      log.info(`[mcp/tools] added virtual xyne-spaces entry for userId=${userId}`);
    }
  }

  // Virtual xyne-spaces-app-tools entry: same pattern as xyne-spaces above.
  // The adapter declares credentialFields: [] (the bot token is sourced from
  // the agent's Spaces bot, not user-supplied), so existing
  // users have no user_mcp_connections row for this server. Without this
  // virtual fallback they'd never see apps-send-message in the picker, and
  // the runtime listToolsForUser path would never spawn the MCP server.
  const hasAppToolsEntry = entries.some((e) => e.serverType === "xyne-spaces-app-tools");
  if (!hasAppToolsEntry) {
    const appToolsServer = await prisma.mcpServer.findUnique({ where: { type: "xyne-spaces-app-tools" } });
    if (appToolsServer) {
      entries.push({
        type: "user",
        serverType: "xyne-spaces-app-tools",
        serverName: appToolsServer.name,
        enforcementType: "virtual",
      });
      log.info(`[mcp/tools] added virtual xyne-spaces-app-tools entry for userId=${userId}`);
    }
  }
  // Virtual research-agent-mcp entry: global stdio proxy configured by env.
  // No user connection row is needed; credentials-loader sources the API key
  // from RESEARCH_AGENT_MCP_API_KEY for every agent/user.
  const hasResearchAgentMcpEntry = entries.some((e) => e.serverType === "research-agent-mcp");
  if (!hasResearchAgentMcpEntry && CONFIG.researchAgentMcpApiKey) {
    const researchAgentMcpServer = await prisma.mcpServer.findUnique({
      where: { type: "research-agent-mcp" },
    });
    if (researchAgentMcpServer) {
      entries.push({
        type: "global",
        serverType: "research-agent-mcp",
        serverName: researchAgentMcpServer.name,
        enforcementType: "virtual",
      });
      log.info(`[mcp/tools] added virtual research-agent-mcp entry for userId=${userId}`);
    }
  }
  // Virtual Heisenberg entry: the internal pipeline service has no user
  // credentials. Its reviewed static adapter uses the deployment-wide
  // HEISENBERG_BASE_URL (with a code default), so every agent can select it
  // without creating a user_mcp_connections row.
  const hasHeisenbergEntry = entries.some((e) => e.serverType === "heisenberg");
  if (!hasHeisenbergEntry) {
    const heisenbergServer = await prisma.mcpServer.findUnique({ where: { type: "heisenberg" } });
    if (heisenbergServer?.enabled) {
      entries.push({ type: "global", serverType: "heisenberg", serverName: heisenbergServer.name, enforcementType: "virtual" });
      log.info(`[mcp/tools] added virtual heisenberg entry for userId=${userId}`);
    }
  }

  // Slack-surface runs do not require a separately configured MCP
  // connection. The verified workspace install supplies credentials.
  const hasSlackEntry = entries.some((entry) => entry.serverType === "slack");
  if (!hasSlackEntry) {
    // runCtx fetched once above (automation app-mode block).
    if (runCtx?.slackDelivery?.surfaceAgentId && runCtx.slackDelivery.teamId) {
      const slackServer = await prisma.mcpServer.findUnique({ where: { type: "slack" } });
      if (slackServer) {
        entries.push({ type: "user", serverType: "slack", serverName: slackServer.name, enforcementType: "virtual" });
        log.info(`[mcp/tools] added virtual slack entry (surface bot token) for userId=${userId}`);
      }
    }
  }

  // Messaging-channel runs get their channel's action tools (send, react,
  // list groups) as a virtual server; execution is local (agent-tools.ts).
  if (runCtx?.channelDelivery && !entries.some((entry) => entry.serverType === runCtx.channelDelivery?.channel)) {
    const channel = runCtx.channelDelivery.channel;
    entries.push({ type: "user", serverType: channel, serverName: getChannel(channel)?.displayName ?? channel, enforcementType: "virtual" });
    log.info(`[mcp/tools] added virtual ${channel} entry (channel account) for userId=${userId}`);
  }

  if (await canNotifyOnWhatsApp(userId, runCtx)) {
    entries.push({ type: "user", serverType: NOTIFY_SERVER_TYPE, serverName: "WhatsApp", enforcementType: "virtual" });
  }

  // A proactivity run uses only what the agent itself was given: drop personal and
  // org-wide fallback connectors, so an unprompted answer never shows more than
  // tagging the agent would. The call route enforces the same (agent-proactivity/).
  if (isProactivityRun(runCtx?.triggerSource)) {
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i]!.type !== "agent" && !SPACES_SERVER_TYPES.has(entries[i]!.serverType)) entries.splice(i, 1);
    }
  }

  log.info(`[mcp/tools] final entries=${entries.map((e) => `${e.serverType}:${e.type}`).join(",")}`);
  return { entries, automationAppSwap, runCtx };
}

interface McpListingContext {
  userId: string;
  sessionId: string;
  agentSlug: string | undefined;
  spacesAppId: string | undefined;
  purpose: "run" | "warm";
}

async function listContextMcpServers({ userId, sessionId, agentSlug, spacesAppId, purpose }: McpListingContext) {
  const listingStartedAt = Date.now();
  const sessionAgentOrgId = await resolveSessionAgentOrgId(userId, spacesAppId);
  const sessionAgentTools = await loadSessionAgentToolsContext(agentSlug, spacesAppId, sessionAgentOrgId);
  const strictAgentToolsConfig = isStrictAgentToolsEnabled()
    ? await withSurfaceDefaultToolsConfig(sessionAgentTools?.toolsConfig, sessionId, spacesAppId, userId)
    : undefined;
  const tenantUniqueId = resolveGatewayTenantForRequest();

  const { entries, automationAppSwap, runCtx } = await buildMcpResolutionEntries({
    userId,
    sessionId: sessionId,
    agentSlug,
    spacesAppId,
    sessionAgentTools,
  });

  // Servers whose ONLY credentials live on one of the agent's custom
  // subagents. Without this the group never reaches the run, the subagent
  // resolves to 0 tools and gets skipped. Existing user/agent/global sources
  // win — the call-time pin in credentials-loader already routes the
  // subagent's own calls to its own identity.
  let subagentListingEntries: SubagentMcpListingEntry[] = [];
  if (sessionAgentTools) {
    try {
      subagentListingEntries = await loadSubagentMcpListingEntries({
        orgId: sessionAgentOrgId,
        subagentNames: sessionAgentTools.toolsConfig?.subagents ?? [],
        existingServerTypes: new Set(entries.map((e) => e.serverType)),
      });
    } catch (err) {
      log.error(`[mcp/tools] subagent connection listing failed for agent=${sessionAgentTools.slug}:`, err);
    }
    if (subagentListingEntries.length > 0) {
      log.info(
        `[mcp/tools] subagent-sourced servers agent=${sessionAgentTools.slug} ` +
        `${subagentListingEntries.map((e) => `${e.serverType}<-${e.subagentName}`).join(",")}`,
      );
    }
  }

  // Fallback: if no xyne-spaces connection exists, try using the agent's app token.
  // Skipped under the automation app-mode swap — that path must NOT re-list the
  // user xyne-spaces server (with app creds) that the swap just removed.
  const hasSpacesConnection = entries.some((e) => e.serverType === "xyne-spaces" && e.type !== "user");
  const appTokenToolsPromise: Promise<Awaited<ReturnType<typeof listToolsForUser>> | null> =
    !hasSpacesConnection && !automationAppSwap
      ? (async () => {
          const appCreds = await getAppTokenCredentials(userId, runCtx);
          if (!appCreds) return null;
          return await listToolsForUser(userId, "xyne-spaces", "Xyne Spaces", appCreds, undefined, { cutoff: true });
        })().catch((err) => {
          log.error("[mcp/tools] App token fallback failed:", err);
          return null;
        })
      : Promise.resolve(null);

  const prefilterSkips = await serverTypesAgentCannotUse(
    entries,
    userId,
    strictAgentToolsConfig,
    sessionAgentTools,
    automationAppSwap ? APP_SWAP_CONFIGURED_AS : undefined,
  );
  const listingEntries = entries.filter((entry) => !prefilterSkips.has(entry.serverType));
  if (prefilterSkips.size > 0) {
    log.info(
      `[mcp/tools] prefilter agent=${sessionAgentTools?.slug ?? "-"} ` +
      `entries=${entries.length} skip=${prefilterSkips.size} [${[...prefilterSkips].join(",")}]`,
    );
  }

  const listingPhaseStartedAt = Date.now();
  const serverMs: Array<[string, number]> = [];
  const subagentResultsPromise = Promise.allSettled(
    subagentListingEntries.map(async (entry) => {
      if (!(await hasConnectorDefinition(entry.serverType))) return null;
      const serverTools = await listToolsForUser(
        userId,
        entry.serverType,
        entry.serverName,
        entry.credentials,
        agentSlug,
        { cutoff: true },
      );
      return {
        ...serverTools,
        sourceSubagent: { id: entry.subagentDefinitionId, name: entry.subagentName },
      } satisfies McpServerTools;
    }),
  );
  const results = await Promise.allSettled(
    listingEntries.map(async (entry) => {
      const entryStartedAt = Date.now();
      try {
        return await listEntryTools(entry);
      } finally {
        serverMs.push([entry.serverType, Date.now() - entryStartedAt]);
      }
    }),
  );
  async function listEntryTools(entry: ListEntry) {
    if (!(await hasConnectorDefinition(entry.serverType))) return null;
    const effective = entry.serverType === "slack"
      ? await loadEffectiveCredentialsWithSpacesFallback(
          userId,
          entry.serverType,
          agentSlug,
          sessionAgentOrgId,
          sessionId,
        )
      : await loadEffectiveCredentials(userId, entry.serverType, agentSlug, undefined, sessionAgentOrgId);
    if (!effective) return null;
    const serverTools = await listToolsForUser(
      userId,
      entry.serverType,
      entry.serverName,
      effective.credentials,
      agentSlug,
      { cutoff: true },
    );
    return { entry, serverTools };
  }

  const data = results
    .filter(
      (
        r,
      ): r is PromiseFulfilledResult<{
        entry: ListEntry;
        serverTools: Awaited<ReturnType<typeof listToolsForUser>>;
      } | null> => r.status === "fulfilled",
    )
    .map((r) => r.value)
    .filter(
      (v): v is { entry: ListEntry; serverTools: Awaited<ReturnType<typeof listToolsForUser>> } =>
        v !== null,
    )
    .map((v) => v.serverTools);

  const errors = results
    .filter((r): r is PromiseRejectedResult => r.status === "rejected")
    .map((r) => (r.reason instanceof Error ? r.reason.message : String(r.reason)));

  if (errors.length > 0) {
    log.error("[mcp/tools] Some servers failed to list tools:", errors);
  }

  const [appTokenToolsResult, subagentResults] = await Promise.all([appTokenToolsPromise, subagentResultsPromise]);
  const slowest = serverMs.reduce<[string, number] | null>((max, cur) => (!max || cur[1] > max[1] ? cur : max), null);
  log.info(
    `[mcp/${purpose === "warm" ? "warm" : "tools"}] timing agent=${agentSlug ?? "-"} setupMs=${listingPhaseStartedAt - listingStartedAt} ` +
    `listMs=${Date.now() - listingPhaseStartedAt} servers=${listingEntries.length} subagentServers=${subagentListingEntries.length}` +
    (slowest ? ` slowest=${slowest[0]}:${slowest[1]}ms` : ""),
  );

  if (appTokenToolsResult) {
    data.push(appTokenToolsResult);
  }

  if (subagentListingEntries.length > 0) {
    for (const result of subagentResults) {
      if (result.status === "rejected") {
        log.error("[mcp/tools] subagent-sourced server failed to list tools:", result.reason);
        continue;
      }
      if (result.value) data.push(result.value);
    }
  }

  return {
    data,
    entries,
    automationAppSwap,
    subagentListingEntries,
    sessionAgentOrgId,
    sessionAgentTools,
    strictAgentToolsConfig,
    tenantUniqueId,
  };
}

export async function warmMcpToolLists(userId: string, agentSlug: string): Promise<number> {
  const { data } = await listContextMcpServers({
    userId,
    sessionId: `warm-${crypto.randomUUID()}`,
    agentSlug,
    spacesAppId: undefined,
    purpose: "warm",
  });
  return data.length;
}

router.get("/:sessionId/mcp/tools", async (req: Request<{ sessionId: string }>, res: Response) => {
  try {
    const userId = req.session!.userId;
    const agentSlug = req.session?.agentSlug;
    const spacesAppId = req.session?.spacesAppId;
    const {
      data,
      entries,
      automationAppSwap,
      subagentListingEntries,
      sessionAgentOrgId,
      sessionAgentTools,
      strictAgentToolsConfig,
      tenantUniqueId,
    } = await listContextMcpServers({ userId, sessionId: req.params.sessionId, agentSlug, spacesAppId, purpose: "run" });

    // Add gateway tools selected in the agent config as extra MCP groups.
    // This is additive: legacy MCP loading remains unchanged.
    if ((agentSlug || spacesAppId) && tenantUniqueId) {
      const agent = spacesAppId
        ? await prisma.agent.findUnique({ where: { spacesAppId }, select: { config: true } })
        : agentSlug && sessionAgentOrgId
          ? await prisma.agent.findUnique({
              where: { orgId_slug: { orgId: sessionAgentOrgId, slug: agentSlug } },
              select: { config: true },
            })
          : null;
      const config = parseToolsConfig(
        (agent?.config as Record<string, unknown> | null | undefined) ?? undefined,
      );
      const selectedGatewayEntries = getEnabledGatewayConfigEntries(config);
      const selectedGatewayToolKeys = new Set(
        (config?.direct ?? []).filter(
          (key): key is string => typeof key === "string" && parseGatewayToolSelectionKey(key) !== null,
        ),
      );
      const selectedGatewayToolTargets = Array.from(selectedGatewayToolKeys)
        .map(parseGatewayToolSelectionKey)
        .filter(
          (target): target is NonNullable<ReturnType<typeof parseGatewayToolSelectionKey>> => target !== null,
        );
      const selectedGatewayServiceNames = new Set([
        ...selectedGatewayEntries.map((entry) => entry.serviceName),
        ...selectedGatewayToolTargets.map((target) => target.serviceName),
      ]);

      if (selectedGatewayServiceNames.size > 0) {
        const gatewayRows = await prisma.serviceRegistry.findMany({
          where: {
            tenantUniqueId,
            serviceName: { in: Array.from(selectedGatewayServiceNames) },
          },
          select: {
            serviceName: true,
            backendId: true,
            tools: true,
          },
          orderBy: [{ serviceName: "asc" }, { backendId: "asc" }],
        });

        for (const row of gatewayRows) {
          const serviceEnabled = selectedGatewayEntries.some((entry) =>
            gatewayEntryMatchesBackend(entry, row.serviceName, row.backendId),
          );
          const rowTools = parseGatewayTools(row.tools);
          const exposedTools = serviceEnabled
            ? rowTools
            : rowTools.filter((tool) =>
                selectedGatewayToolKeys.has(
                  gatewayToolSelectionKey(row.serviceName, row.backendId, tool.name),
                ),
              );
          if (exposedTools.length === 0) continue;

          const tools = exposedTools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
            serviceName: row.serviceName,
            backendId: row.backendId,
            selectionKey: gatewayToolSelectionKey(row.serviceName, row.backendId, tool.name),
          }));
          const writeTools = exposedTools
            .filter((tool) => requiresGatewayToolApproval(tool))
            .map((tool) => tool.name);

          data.push({
            serverType: gatewayCatalogSource(row.serviceName, row.backendId),
            // Runtime tool names are derived from serverName in xyne-claw.
            // Keep the historical namespace stable (service/backendId) while
            // the toolbox catalog presents the friendly "Service (backendId)"
            // label to users.
            serverName: `${row.serviceName}/${row.backendId}`,
            displayName: gatewayDisplayName(row.serviceName, row.backendId),
            tools,
            writeTools,
          });
        }
      }
    }

    // Append custom HTTP tools (bitbucket/slack/grafana) to their servers — see
    // CUSTOM_TOOL_INJECTIONS. Slack/grafana surface even when the upstream MCP
    // list failed (createIfMissing); all dedupe by tool name.
    injectCustomTools(data, entries);

    // Append Knowledge Base tools as a DEDICATED `knowledge-base` server when
    // EITHER the agent has at least one AgentCollection grant (allowlist mode)
    // OR the agent is configured with kbScope="USER" (inherits caller's full
    // KB). Kept separate from `xyne-spaces` so the parent agent (not the
    // spaces subagent) can call them directly — see the parent-hoist branch
    // in xyne-claw/src/routes/run.ts. Without that separation the tools
    // would be folded into the spaces subagent's palette and only reachable
    // through delegation.
    if (agentSlug || spacesAppId) {
      const agentRow = spacesAppId
        ? await prisma.agent.findUnique({
            where: { spacesAppId },
            select: { kbScope: true, _count: { select: { collections: true } } },
          })
        : agentSlug && sessionAgentOrgId
          ? await prisma.agent.findUnique({
              where: { orgId_slug: { orgId: sessionAgentOrgId, slug: agentSlug } },
              select: { kbScope: true, _count: { select: { collections: true } } },
            })
          : null;
      const isUserScoped = agentRow?.kbScope === "USER";
      const kbCount = agentRow?._count.collections ?? 0;
      if (isUserScoped || kbCount > 0) {
        data.push({
          serverType: "knowledge-base",
          serverName: "Knowledge Base",
          tools: [...KB_TOOLS],
          writeTools: [], // all four tools are read-only by design
        });
        log.info(
          `[mcp/tools] added knowledge-base server (agent=${agentSlug}, scope=${isUserScoped ? "USER" : "COLLECTIONS"}, grants=${kbCount}, tools=${KB_TOOLS.length})`,
        );
      }
    }

    // Built-in webfetch — a claw-auth-executed tool with no upstream connector
    // and no credentials. Surfaced for every agent so it can be selected under
    // "System Tools" (catalogued as source `custom:webfetch`); agents that did
    // NOT select it get it filtered out by the tools.custom gate in
    // xyne-claw/src/routes/run.ts. Execution is handled inline in /mcp/call.
    data.push({
      serverType: WEBFETCH_SERVER_TYPE,
      serverName: WEBFETCH_SERVER_NAME,
      // webfetch + read-only agent-config introspection tools. All System Tools
      // (custom:* slugs); agents opt in via tools.custom[]. Execution inline below.
      tools: [...WEBFETCH_CUSTOM_TOOLS, ...AGENT_INTROSPECT_TOOLS, ...ORCHESTRATOR_TOOLS],
      writeTools: [],
    });

    // ── Non-automation runs: app-tools shows ONLY its app-native tools ─────
    // The app-tools server mounts the full Spaces registry so it can be the
    // sole Spaces server on automation runs (the entry-stage swap above). On
    // every OTHER run those registry tools must not be reachable through the
    // bot identity — a human's call would execute with app credentials and
    // skip user ACLs. So outside the swap, app-tools is reduced to its
    // app-native tools regardless of whether a user xyne-spaces server is
    // present (the old name-collision de-dup left the full registry exposed
    // whenever the user server happened to be missing).
    if (!automationAppSwap) {
      const appToolsIdx = data.findIndex((s2) => s2.serverType === "xyne-spaces-app-tools");
      if (appToolsIdx >= 0) {
        const appTools = data[appToolsIdx]!;
        const kept = appTools.tools.filter((t) => APP_ONLY_TOOL_NAMES.has(t.name));
        const removed = appTools.tools.length - kept.length;
        if (removed > 0) {
          // McpServerTools.tools/writeTools are readonly — replace the object.
          data[appToolsIdx] = {
            ...appTools,
            tools: kept,
            writeTools: appTools.writeTools.filter((n) => APP_ONLY_TOOL_NAMES.has(n)),
          };
          log.info(
            `[mcp/tools] hid ${removed} Spaces registry tool(s) on xyne-spaces-app-tools ` +
            `(non-automation run) for userId=${userId}`,
          );
        }
      }
    }

    if (strictAgentToolsConfig && sessionAgentTools) {
      const entryTypes = new Map<string, EnforcementLogType>();
      for (const entry of entries) {
        const type = enforcementLogTypeForEntry(entry);
        entryTypes.set(serverToolsKey(entry.serverType, entry.serverName), type);
        entryTypes.set(entry.serverType, type);
      }
      for (const serverTools of data) {
        if (!entryTypes.has(serverTools.serverType)) entryTypes.set(serverTools.serverType, "virtual");
      }
      data.splice(
        0,
        data.length,
        ...enforceMcpToolsListing(
          data,
          strictAgentToolsConfig,
          sessionAgentTools.slug,
          entryTypes,
          sessionAgentTools.subagentToolRefs,
          automationAppSwap ? APP_SWAP_CONFIGURED_AS : undefined,
        ),
      );
    }

    // Under the swap, app-tools is this run's xyne-spaces: list it under that type so the
    // runner's grant matching and the "configured but unresolved" check see the server the
    // agent config names. /mcp/call and /actions/sign route xyne-spaces back to app-tools.
    if (automationAppSwap) {
      const appToolsIdx = data.findIndex((s) => s.serverType === "xyne-spaces-app-tools");
      if (appToolsIdx >= 0) {
        data[appToolsIdx] = { ...data[appToolsIdx]!, serverType: "xyne-spaces", serverName: "Xyne Spaces" };
      }
    }

    // Servers the agent's selection grants that never reached `data`: no
    // credential path for this user, or a listing that failed. Dropping them
    // silently left the agent unaware that its config promised those tools, so
    // it could not offer the one fix — the user connecting the server.
    let unresolvedConfigured: UnresolvedConfiguredServer[] = [];
    if (sessionAgentTools?.hasStoredSelection && sessionAgentTools.toolsConfig) {
      try {
        unresolvedConfigured = await findUnresolvedConfiguredServers({
          userId,
          config: sessionAgentTools.toolsConfig,
          resolvedServerTypes: new Set(data.map((server) => server.serverType)),
          credentialedServerTypes: new Set([
            ...entries.map((entry) => entry.serverType),
            ...subagentListingEntries.map((entry) => entry.serverType),
          ]),
        });
      } catch (err) {
        log.warn(`[mcp/tools] unresolved-configured lookup failed (non-fatal) agent=${sessionAgentTools.slug}:`, err);
      }
      if (unresolvedConfigured.length > 0) {
        log.info(
          `[mcp/tools] configured-but-unresolved agent=${sessionAgentTools.slug} ` +
          unresolvedConfigured.map((u) => `${u.serverType}:${u.reason}`).join(","),
        );
      }
    }

    // `unresolvedConfigured` rides beside `data`, not inside it: older claw
    // builds read only `data` and keep working unchanged.
    res.json({ success: true, data, ...(unresolvedConfigured.length > 0 ? { unresolvedConfigured } : {}) });
  } catch (err) {
    log.error("[mcp/tools] error:", err);
    res.status(500).json({ success: false, error: "Internal server error" });
  }
});

// A call from Claw's data plane may name its Spaces transit lane: the Spaces data the tool reads
// then comes back encrypted to the data plane (lib/spaces-transit-lane.ts).
function inSpacesTransitLane(req: Request, _res: Response, next: NextFunction): void {
  const version = callerService(req) === "xyne-claw-data-plane" ? parseLane(req.headers[DATA_PLANE_LANE_HEADER]) : undefined;
  if (version) withSpacesTransitLane(version, next);
  else next();
}

router.post("/:sessionId/mcp/call", inSpacesTransitLane, async (req: Request<{ sessionId: string }>, res: Response) => {
  const startedAt = Date.now();
  try {
    const userId = req.session!.userId;
    const agentSlug = req.session?.agentSlug;
    const spacesAppId = req.session?.spacesAppId;
    const sessionAgentOrgId = await resolveSessionAgentOrgId(userId, spacesAppId);
    const sessionAgentTools = await loadSessionAgentToolsContext(agentSlug, spacesAppId, sessionAgentOrgId);
    const strictAgentToolsConfig = isStrictAgentToolsEnabled()
      ? await withSurfaceDefaultToolsConfig(sessionAgentTools?.toolsConfig, req.params.sessionId, spacesAppId, userId)
      : undefined;
    const { serverType: requestedServerType, tool, params, permission, backendId, subagentId } = req.body as {
      serverType?: string;
      tool?: string;
      params?: Record<string, unknown>;
      permission?: string;
      backendId?: string;
      // Set by xyne-claw when the invoking tool belongs to a subagent's
      // palette. Selects a SubagentMcpConnection identity in the resolver.
      subagentId?: string;
    };

    if (!requestedServerType || typeof requestedServerType !== "string") {
      res.status(400).json({ success: false, error: "serverType is required" });
      return;
    }
    let serverType: string = requestedServerType;

    if (!tool || typeof tool !== "string") {
      res.status(400).json({ success: false, error: "tool is required" });
      return;
    }

    // Knowledge Base is a virtual server — no connector definition / no
    // credentials. Tools are dispatched inline below using the agent's stored
    // KB grants + the user's spaces session. Short-circuit here BEFORE the
    // connector + credentials checks so they don't reject a valid call.
    //
    // SECURITY:
    // - ALL kb-* tools are read-only by design (see KB_TOOL_NAMES, writeTools
    //   set to []). They intentionally bypass the write-action approval flow
    //   below — if a future change adds a mutating KB tool, it MUST be routed
    //   through validateWriteAction (above) instead of this branch.
    // - The handlers re-fetch the user's accessible KB tree from spaces on
    //   every call, so a revoked permission stops working immediately — the
    //   agent's stored allowlist is intersected with the live spaces access.
    // - agentSlug comes from the HMAC-signed session token (see
    //   require-session-token.ts); a caller can't spoof it to read another
    //   agent's KB scope. userId is similarly signed.
    if (serverType === "knowledge-base") {
      if (!(KB_TOOL_NAMES as readonly string[]).includes(tool)) {
        res.status(400).json({ success: false, error: `Unknown knowledge-base tool: ${tool}` });
        return;
      }
      if (!agentSlug) {
        res.status(400).json({ success: false, error: "agentSlug is required for KB tools" });
        return;
      }
      try {
        const p = (params ?? {}) as Record<string, unknown>;
        let out: KbHandlerResult;
        switch (tool as KbToolName) {
          case "kb-list-resources":
            out = await handleKbListResources({ userId, agentSlug });
            break;
          case "kb-search":
            out = await handleKbSearch({
              userId,
              agentSlug,
              query: String(p["query"] ?? ""),
              ...(typeof p["collectionId"] === "string" ? { collectionId: p["collectionId"] as string } : {}),
              ...(typeof p["limit"] === "number" ? { limit: p["limit"] as number } : {}),
              ...(typeof p["offset"] === "number" ? { offset: p["offset"] as number } : {}),
              ...(typeof p["createdBy"] === "string" ? { createdBy: p["createdBy"] as string } : {}),
              ...(typeof p["before"] === "string" ? { before: p["before"] as string } : {}),
              ...(typeof p["after"] === "string" ? { after: p["after"] as string } : {}),
              ...(typeof p["on"] === "string" ? { on: p["on"] as string } : {}),
              ...(typeof p["range"] === "string" ? { range: p["range"] as string } : {}),
            });
            break;
          case "kb-list-files":
            out = await handleKbListFiles({
              userId,
              agentSlug,
              collectionId: String(p["collectionId"] ?? ""),
              ...(typeof p["depth"] === "number" ? { depth: p["depth"] as number } : {}),
            });
            break;
          case "kb-read-file":
            out = await handleKbReadFile({ userId, agentSlug, fileId: String(p["fileId"] ?? "") });
            break;
          case "kb-get-chunks":
            out = await handleKbGetChunks({
              userId,
              agentSlug,
              fileId: String(p["fileId"] ?? ""),
              startChunkIndex:
                typeof p["startChunkIndex"] === "number"
                  ? (p["startChunkIndex"] as number)
                  : Number(p["startChunkIndex"] ?? 0),
              ...(typeof p["limit"] === "number" ? { limit: p["limit"] as number } : {}),
            });
            break;
          case "kb-search-within-doc":
            out = await handleKbSearchWithinDoc({
              userId,
              agentSlug,
              fileId: String(p["fileId"] ?? ""),
              query: String(p["query"] ?? ""),
              ...(typeof p["limit"] === "number" ? { limit: p["limit"] as number } : {}),
            });
            break;
        }
        res.json({
          success: true,
          data: {
            content: out.content,
            ...(out.citations && out.citations.length > 0 ? { citations: out.citations } : {}),
            ...(out.isError ? { isError: true } : {}),
            ...(out.debug ? { debug: out.debug } : {}),
          },
        });
      } catch (err) {
        log.error(`[mcp/call] kb-tool error tool=${tool}:`, err);
        res.json({
          success: true,
          data: {
            content: `KB tool failed: ${errMsg(err)}`,
            isError: true,
          },
        });
      }
      return;
    }

    // A proactivity run (an answer nobody tagged the agent for) is read-only, reads only
    // the room and public channels in Spaces, and uses only the agent's own connectors.
    // Checked before everything below, so no later branch can widen it.
    const { getSession: getRunSession } = await import("./webhook.js");
    const proactivityCtx = await getRunSession(req.params.sessionId).catch(() => null);
    let callParams = params ?? {};
    if (isProactivityRun(proactivityCtx?.triggerSource)) {
      const definitions = await Promise.all(
        [serverType, ...(serverType === "xyne-spaces-app-tools" ? ["xyne-spaces"] : [])].map((type) =>
          resolveConnectorDefinition(type).catch(() => undefined),
        ),
      );
      const isWriteTool = definitions.some((definition) =>
        definition?.writePolicy
          ? isWriteToolUnderPolicy(definition.writePolicy, tool)
          : (definition?.writeTools?.includes(tool) ?? false),
      );
      const isAgentConnector = sessionAgentTools?.id
        ? Boolean(
            await prisma.agentMcpConnection.findFirst({
              where: { agentId: sessionAgentTools.id, mcpServer: { type: serverType } },
              select: { id: true },
            }),
          )
        : false;
      const verdict = await checkProactivityCall({
        serverType,
        tool,
        params: callParams,
        isWriteTool,
        isAgentConnector,
        roomChannelId: proactivityCtx?.channelId ?? "",
        bot:
          proactivityCtx?.spacesAppUserId && proactivityCtx.workspaceId
            ? { userId: proactivityCtx.spacesAppUserId, workspaceId: proactivityCtx.workspaceId }
            : null,
      });
      if (!verdict.allow) {
        log.info(`[mcp/call] proactivity run refused ${serverType}/${tool} session=${req.params.sessionId}`);
        res.json({ success: true, data: { content: verdict.message, isError: true } });
        return;
      }
      callParams = verdict.params;
    }

    const callServerName = strictAgentToolsConfig
      ? await resolveServerNameForMcpCall(serverType, backendId)
      : serverType;

    if (
      strictAgentToolsConfig &&
      !isMcpToolAllowedByAgentConfig(
        strictAgentToolsConfig,
        serverType,
        callServerName,
        tool,
        parseGatewayServerType,
        // Connector is the source of record for write tools, so the call gate's
        // open-palette check matches what the listing already showed.
        (await resolveConnectorDefinition(serverType).catch(() => undefined))?.writeTools?.includes(tool),
      ) &&
      // Custom-subagent escape hatch: tools referenced by the agent's enabled
      // subagent definitions are callable even though the agent's own config
      // omits them — the subagent is the intended access path. Mirrors the
      // retention in enforceMcpToolsListing; without this the listing offers
      // tools the call gate then 403s ("MCP tool is not enabled for this
      // agent" from inside subagent palettes).
      !subagentReferencingTool(sessionAgentTools?.subagentToolRefs ?? [], { name: tool })
    ) {
      res.status(403).json({ success: false, error: "MCP tool is not enabled for this agent" });
      return;
    }

    // WhatsApp notify — virtual server. The recipient is the session's own
    // user, never a parameter, and the grant is re-checked here because the
    // listing is not the authority.
    if (serverType === NOTIFY_SERVER_TYPE) {
      const { getSession } = await import("./webhook.js");
      const notifyCtx = await getSession(req.params.sessionId).catch(() => null);
      if (tool !== NOTIFY_TOOL_NAME || !(await canNotifyOnWhatsApp(userId, notifyCtx))) {
        res.status(403).json({ success: false, error: "WhatsApp notifications are not available for this run" });
        return;
      }
      const text = typeof (params as Record<string, unknown> | undefined)?.["text"] === "string"
        ? ((params as Record<string, unknown>)["text"] as string).trim()
        : "";
      if (!text) {
        res.json({ success: true, data: { content: JSON.stringify({ ok: false, error: "text is required" }) } });
        return;
      }
      const sent = await notifyUser({ userId, orgId: notifyCtx?.agentOrgId ?? null, text });
      res.json({ success: true, data: { content: JSON.stringify(sent) } });
      return;
    }

    // Messaging-channel action tools — virtual server, no connector / no
    // credentials; the account's live connection is the credential. Only a run
    // that ORIGINATED on that channel account may use them (the session ctx
    // is the authority), and per-account gates decide what the agent may do.
    if (isMessagingChannelKey(serverType)) {
      const { getSession } = await import("./webhook.js");
      const channelCtx = await getSession(req.params.sessionId).catch(() => null);
      const delivery = channelCtx?.channelDelivery;
      if (!delivery || delivery.channel !== serverType) {
        res.status(403).json({ success: false, error: `${serverType} tools are only available to runs started from a ${serverType} account` });
        return;
      }
      if (!isChannelAgentTool(serverType, tool)) {
        res.status(400).json({ success: false, error: `Unknown ${serverType} tool: ${tool}` });
        return;
      }
      const content = await handleChannelAgentTool({ target: delivery, tool, params: (params ?? {}) as Record<string, unknown> });
      res.json({ success: true, data: { content } });
      return;
    }

    // Built-in webfetch — virtual server, no connector / no credentials. Like
    // the knowledge-base branch, short-circuit BEFORE the connector + credential
    // checks. The tool is read-only (fetch → markdown), so it does not go
    // through the write-action approval flow.
    if (serverType === WEBFETCH_SERVER_TYPE) {
      const isIntrospect = (AGENT_INTROSPECT_TOOL_NAMES as readonly string[]).includes(tool);
      const isOrchestrator = (ORCHESTRATOR_TOOL_NAMES as readonly string[]).includes(tool);
      const isWebfetch = tool === "webfetch" || tool === "webfetch_high_limit";
      if (!isWebfetch && !isIntrospect && !isOrchestrator) {
        res.status(400).json({ success: false, error: `Unknown built-in tool: ${tool}` });
        return;
      }
      try {
        const content = isIntrospect
          ? await handleAgentIntrospect(tool, params ?? {}, sessionAgentOrgId, userId)
          : isOrchestrator
            ? await postAgentCallProposal(params ?? {}, {
                userId,
                sessionId: req.params.sessionId,
                ...(agentSlug ? { agentSlug } : {}),
                ...(spacesAppId ? { spacesAppId } : {}),
                ...(sessionAgentOrgId ? { orgId: sessionAgentOrgId } : {}),
              })
            : await handleWebfetch(params ?? {}, { highLimit: tool === "webfetch_high_limit" });
        res.json({ success: true, data: { content } });
      } catch (err) {
        log.error(`[mcp/call] built-in tool error (${tool}):`, err);
        res.json({
          success: true,
          data: {
            content: `${tool} failed: ${errMsg(err)}`,
            isError: true,
          },
        });
      }
      return;
    }

    // Gateway server handling (gateway:<serviceName>[:<backendId>]) — passes
    // calls through to the mcpgateway execution service. Validate agent has
    // enabled the service in its config and enforce write-tool approval.
    const gatewayTarget = parseGatewayServerType(serverType);
    if (gatewayTarget) {
      const tenantUniqueId = resolveGatewayTenantForRequest();
      if (!tenantUniqueId) {
        res.status(400).json({ success: false, error: "Gateway tenant is not configured" });
        return;
      }

      if (!agentSlug && !spacesAppId) {
        res.status(401).json({ success: false, error: "No agent session" });
        return;
      }

      const agent = spacesAppId
        ? await prisma.agent.findUnique({ where: { spacesAppId }, select: { config: true } })
        : agentSlug && sessionAgentOrgId
          ? await prisma.agent.findUnique({
              where: { orgId_slug: { orgId: sessionAgentOrgId, slug: agentSlug } },
              select: { config: true },
            })
          : null;
      const config = parseToolsConfig((agent?.config as Record<string, unknown> | null | undefined) ?? {});

      if (backendId && gatewayTarget.backendId && backendId !== gatewayTarget.backendId) {
        res.status(400).json({ success: false, error: "backendId conflicts with serverType" });
        return;
      }

      const effectiveBackendId = gatewayTarget.backendId ?? backendId;
      const gatewayEnabled =
        (config &&
          isGatewayToolEnabledInConfig(config, gatewayTarget.serviceName, tool, effectiveBackendId)) ||
        // Same custom-subagent escape hatch as the strict gate above.
        !!subagentReferencingTool(sessionAgentTools?.subagentToolRefs ?? [], { name: tool });
      if (!gatewayEnabled) {
        res.status(403).json({ success: false, error: "Gateway tool not enabled for this agent" });
        return;
      }

      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { email: true },
      });
      if (!user) {
        res.status(404).json({ success: false, error: "User not found" });
        return;
      }

      const descriptor = await findGatewayToolDescriptor(
        tenantUniqueId,
        gatewayTarget.serviceName,
        tool,
        effectiveBackendId,
      );
      if (!descriptor) {
        res
          .status(404)
          .json({ success: false, error: `Gateway tool not found: ${gatewayTarget.serviceName}/${tool}` });
        return;
      }

      const requiresApproval = requiresGatewayToolApproval(descriptor);
      const effectivePermission = requiresApproval ? "ask" : (permission ?? "allow");

      log.info(
        `[mcp/call] user=${userId} server=${serverType} tool=${tool} permission=${effectivePermission}${requiresApproval ? " (gateway approval required, forced ask)" : ""}`,
      );

      // Hard deny. Distinct from "ask": there is no approval that unblocks it,
      // because there is nobody to ask. Used by unattended runs (an awakened
      // agent in shadow or observe mode) where a write must be impossible
      // rather than merely queued behind a card no human will ever click.
      if (effectivePermission === "deny") {
        log.info(`[mcp/call] denied ${serverType}/${tool} for user=${userId} (permission=deny)`);
        res.json({
          success: true,
          data: {
            content: `Blocked: this run is not permitted to call ${tool}. It is running without write access; describe what you would have done instead.`,
          },
        });
        return;
      }

      if (effectivePermission === "ask") {
        const action = { serverType, tool, params: params ?? {}, userId };
        const signature = signAction(action);
        res.json({
          success: true,
          data: { content: `Action queued for approval: ${tool}`, pendingAction: { ...action, signature } },
        });
        return;
      }

      const execution = await executeGatewayTool(tenantUniqueId, user.email, {
        serviceName: gatewayTarget.serviceName,
        toolName: tool,
        arguments: params ?? {},
        ...(effectiveBackendId ? { backendId: effectiveBackendId } : {}),
      });

      if (!execution.success) {
        const errorMessage = formatGatewayExecutionError(execution, gatewayTarget.serviceName, tool);
        res.json({ success: true, data: { content: `Error: ${errorMessage}` } });
        return;
      }

      const content =
        typeof execution.result === "string" ? execution.result : JSON.stringify(execution.result ?? {});

      res.json({ success: true, data: { content } });
      return;
    }

    // The agent-config gates above saw the type the runner listed; from here on the call
    // runs against the server that serves it (app-tools for xyne-spaces under the swap).
    serverType = await backingServerType(serverType, userId, req.params.sessionId, spacesAppId);

    if (!(await hasConnectorDefinition(serverType))) {
      res.status(400).json({ success: false, error: `No adapter for server type: ${serverType}` });
      return;
    }

    const effective = await loadEffectiveCredentialsWithSpacesFallback(
      userId,
      serverType,
      agentSlug,
      sessionAgentOrgId,
      req.params.sessionId,
      subagentId,
    );
    if (!effective) {
      res
        .status(404)
        .json({ success: false, error: `No connection found for user and server type: ${serverType}` });
      return;
    }
    const globalGateToolsConfig =
      effective.source === "global" ? await withSdlcRunTools(sessionAgentTools?.toolsConfig, req.params.sessionId) : undefined;
    if (
      isStrictAgentToolsEnabled() &&
      effective.source === "global" &&
      globalGateToolsConfig &&
      sessionAgentTools &&
      !isMcpToolAllowedByAgentConfig(
        globalGateToolsConfig,
        serverType,
        callServerName,
        tool,
        parseGatewayServerType,
      ) &&
      !subagentReferencingTool(sessionAgentTools.subagentToolRefs, { name: tool })
    ) {
      logGlobalServerExcludedOnce(req.params.sessionId, callServerName, sessionAgentTools.slug);
      res.status(403).json({ success: false, error: "Global MCP server is not enabled for this agent" });
      return;
    }
    const credentials = effective.credentials;
    // Record that this tool call used the user's PRIVATE credential (a
    // personally-connected connector: google, microsoft, bitbucket, …), so
    // the admin "All Runs" ACL hides this run from OTHER admins. Crucially
    // this EXCLUDES the ambient Spaces session (xyne-spaces also resolves to
    // source "user") — every spaces-agent run reads Spaces, so marking it
    // would hide nearly everything and defeat the feature. See
    // isPrivateUserCredential. Fire-and-forget — never block the tool call.
    if (isPrivateUserCredential(serverType, effective.source)) {
      agentRunRepository
        .markUsedUserToken(req.params.sessionId)
        .catch((e) =>
          log.warn(
            `[mcp/call] markUsedUserToken failed for ${req.params.sessionId}: ${errMsg(e)}`,
          ),
        );
    }

    // Default-fill spaces-* tool args from the run's attached context — only
    // fills slots the LLM left empty. See mcp/attached-context-injector.ts.
    // Reads from Redis keyed by the URL sessionId (set in /run). If nothing was
    // attached, this is a no-op fast path.
    const attachedItems = await loadAttachedContextForSession(req.params.sessionId);
    let effectiveParams = injectAttachedContextDefaults(serverType, tool, callParams, attachedItems);

    // xyne-dashboard: force-set the run's dashboard scalars (stored in /run,
    // see mcp/run-scalars.ts). Authoritative — overwrites anything the model
    // put in these slots so a hallucinated dataSourceId/draftId can never
    // reach the Spaces endpoints.
    if (serverType === "xyne-dashboard") {
      const scalars = await loadRunScalars(req.params.sessionId);
      effectiveParams = {
        ...effectiveParams,
        ...(scalars.dataSourceId ? { dataSourceId: scalars.dataSourceId } : {}),
        ...(scalars.draftId ? { draftId: scalars.draftId } : {}),
        ...(scalars.focusedComponentId ? { focusedComponentId: scalars.focusedComponentId } : {}),
      };
    }

    // Write tools always require approval — cannot be overridden by agent config
    const definition = await resolveConnectorDefinition(serverType);
    const isWriteTool = definition?.writePolicy
      ? isWriteToolUnderPolicy(definition.writePolicy, tool)
      : (definition?.writeTools?.includes(tool) ?? false);
    const effectivePermission = isWriteTool ? "ask" : (permission ?? "allow");

    log.info(
      `[mcp/call] user=${userId} server=${serverType} tool=${tool} permission=${effectivePermission}${isWriteTool ? " (write-tool, forced ask)" : ""}`,
      {
        event: "mcp_call_start",
        userId,
        server: serverType,
        tool,
        permission: effectivePermission,
        isWriteTool,
      },
    );

    // Hard deny. Distinct from "ask": there is no approval that unblocks it,
    // because there is nobody to ask. Used by unattended runs (an awakened
    // agent in shadow or observe mode) where a write must be impossible
    // rather than merely queued behind a card no human will ever click.
    if (effectivePermission === "deny") {
      log.info(`[mcp/call] denied ${serverType}/${tool} for user=${userId} (permission=deny)`);
      res.json({
        success: true,
        data: {
          content: `Blocked: this run is not permitted to call ${tool}. It is running without write access; describe what you would have done instead.`,
        },
      });
      return;
    }

    // Filing a personal canvas into a hub widens its audience: only an approved (signed "ask") call may.
    // Keyed on tool only: automation runs reach the same handler as xyne-spaces-app-tools.
    if (tool === SDLC_TOOL_NAMES.writeArtifact) {
      effectiveParams = { ...effectiveParams, adoptApproved: effectivePermission === "ask" };
    }

    if (effectivePermission === "ask") {
      const validationError = await validateWriteAction(serverType, tool, effectiveParams, {
        ...credentials,
        userId,
      });
      if (validationError) {
        log.info(`[mcp/call] validator rejected ${serverType}/${tool}: ${validationError}`);
        res.json({ success: true, data: { content: `Cannot ${tool}: ${validationError}` } });
        return;
      }
      const action = writeActionPayload({
        // The executing server (app-tools under the swap): approved-write runs the action
        // by this type, with that server's credentials.
        serverType,
        tool,
        params: effectiveParams,
        userId,
        subagentId: effective.viaSubagent,
      });
      const signature = signAction(action);
      res.json({
        success: true,
        data: { content: `Action queued for approval: ${tool}`, pendingAction: { ...action, signature } },
      });
      return;
    }

    // Handle custom tools locally instead of forwarding to MCP server
    if (serverType === "bitbucket" && tool === "upload-pr-screenshot") {
      const result = await handleUploadPrScreenshot(credentials, params ?? {});
      res.json({ success: true, data: result });
      return;
    }
    if (serverType === "bitbucket" && tool === "get-pr-comments") {
      const result = await handleGetPrComments(credentials, params ?? {});
      res.json({ success: true, data: result });
      return;
    }
    if (serverType === "bitbucket" && tool === "list-pull-requests") {
      const result = await handleListPullRequests(credentials, params ?? {});
      res.json({ success: true, data: result });
      return;
    }
    if (serverType === "bitbucket" && tool === "get-pr-template") {
      const result = await handleGetPrTemplate(credentials, params ?? {});
      res.json({ success: true, data: result });
      return;
    }

    // GitHub: proof-of-test media → GitHub's user-attachments CDN, returning
    // PR-ready markdown. Runs here (not in claw) because the connection's PAT
    // is decrypted server-side and never leaves this process.
    if (serverType === "github" && tool === "upload-pr-attachment") {
      const result = await handleUploadPrAttachment(credentials, params ?? {});
      res.json({ success: true, data: result });
      return;
    }

    // GitHub growth & audience tools (stargazers, star history, traffic,
    // forks, releases, contributor activity, community pulse). All read-only,
    // all served here against the connection's PAT — the upstream github MCP
    // server exposes none of these.
    if (serverType === "github" && isGithubInsightsTool(tool)) {
      const result = await handleGithubInsightsTool(tool, credentials, params ?? {});
      res.json({ success: true, data: result });
      return;
    }

    // Postman: on-demand monitor run (added to the postman MCP toolset via
    // POSTMAN_CUSTOM_TOOLS). Handled locally against the Postman API using
    // the connection's stored API key. Collection EXECUTION lives in the
    // sandbox as the postman_sbx tool (xyne-claw-shared), not here.
    if (serverType === "postman" && tool === "runMonitor") {
      const content = await handleRunMonitor(credentials, params ?? {});
      res.json({ success: true, data: { content } });
      return;
    }

    // Slack: private-aware, paginated channel resolver (name → ID)
    if (serverType === "slack" && tool === "slack_find_channel") {
      const content = await handleSlackFindChannel(credentials, params ?? {});
      res.json({ success: true, data: { content } });
      return;
    }

    // Handle Grafana custom tools locally — for ANY grafana-family connector.
    // `credentials` were resolved above for this exact serverType, so the query
    // runs against the right Grafana instance (e.g. Hyperswitch India).
    if (isGrafanaFamilyType(serverType) && tool.startsWith("grafana-")) {
      try {
        let content: string = "";
        let citations: Citation[] | undefined;
        const p = params ?? {};
        // Normalize credential field names. The static "grafana" connector uses
        // {url, token}; other grafana-family connectors may name the base URL /
        // service-account token differently. The handlers read url/token, so map
        // common aliases here — keeps the static connector unchanged (url/token
        // resolve first) while letting e.g. grafana-hyperswitch-india work even
        // if it stored its creds under different field names.
        const gfCreds: Record<string, unknown> = {
          ...credentials,
          url: credentials["url"] ?? credentials["baseUrl"] ?? credentials["grafanaUrl"],
          token:
            credentials["token"] ??
            credentials["apiKey"] ??
            credentials["serviceAccountToken"] ??
            credentials["serviceAccount"],
        };
        // query-* handlers return { content, citations }; list-metrics still
        // returns a bare string. Normalize both into { content, citations? }.
        const unwrap = (r: string | { content: string; citations?: Citation[] }): void => {
          if (typeof r === "string") {
            content = r;
          } else {
            content = r.content;
            citations = r.citations;
          }
        };
        switch (tool) {
          case "grafana-query-logs":
            unwrap(await handleGrafanaQueryLogs(gfCreds, p));
            break;
          case "grafana-list-metrics":
            unwrap(await handleGrafanaListMetrics(gfCreds, p));
            break;
          case "grafana-query-metrics":
            unwrap(await handleGrafanaQueryMetrics(gfCreds, p));
            break;
          case "grafana-query-database":
            unwrap(await handleGrafanaQueryDatabase(gfCreds, p));
            break;
          default:
            content = `Unknown grafana tool: ${tool}`;
        }
        res.json({ success: true, data: { content, ...(citations?.length ? { citations } : {}) } });
      } catch (err) {
        res.json({
          success: true,
          data: { content: `Error: ${errMsg(err)}` },
        });
      }
      return;
    }

    // KB tools are short-circuited above (before connector + creds checks) —
    // see the `serverType === "knowledge-base"` branch near the top of this
    // handler. No second dispatch here.

    // Handle spaces-trigger-agent locally — call /run to start the target agent
    if (serverType === "xyne-spaces" && tool === "spaces-trigger-agent") {
      const p = effectiveParams;
      const targetAgent = p["targetAgent"] as string;
      const task = p["task"] as string;
      const convId = p["conversationId"] as string | undefined;
      const chanId = p["channelId"] as string | undefined;

      if (!targetAgent || !task) {
        res.status(400).json({ success: false, error: "targetAgent and task are required" });
        return;
      }

      try {
        const sourceAgentOrgId = spacesAppId
          ? (await prisma.agent.findUnique({ where: { spacesAppId }, select: { orgId: true } }))?.orgId
          : sessionAgentOrgId;
        const targetAgentRow = sourceAgentOrgId
          ? await prisma.agent.findUnique({
              where: { orgId_slug: { orgId: sourceAgentOrgId, slug: targetAgent } },
            })
          : null;
        if (!targetAgentRow) {
          log.warn(
            `[mcp/trigger-agent] agent org-scoped miss slug=${targetAgent} orgId=${sourceAgentOrgId ?? "none"} userId=${userId ?? "none"} spacesAppId=${spacesAppId ?? "none"}`,
          );
          res.json({
            success: true,
            data: { content: `Failed to trigger ${targetAgent}: target agent not found in this org` },
          });
          return;
        }

        const run = await runFor({
          userId,
          task: `${task}\n\n## Session Metadata\n- channelId: ${chanId ?? "unknown"}\n- conversationId: ${convId ?? "unknown"}`,
          agentSlug: targetAgent,
          orgId: targetAgentRow.orgId,
          ...(chanId ? { channelId: chanId } : {}),
          // Don't pass conversationId — it causes session resume with prior agent context.
          // Session Metadata is injected into the task text instead.
          callbackUrl: `${CONFIG.internalUrl}/claw/api/v1/webhook/result`,
        }, { userId });

        const runBody: { success: boolean; sessionId?: string; error?: string } = run.ok
          ? { success: true, sessionId: run.sessionId }
          : { success: false, error: run.error };

        if (!runBody.success) {
          res.json({
            success: true,
            data: { content: `Failed to trigger ${targetAgent}: ${runBody.error ?? "unknown error"}` },
          });
          return;
        }

        // Store session context for the callback
        const { setSession, getSession } = await import("./webhook.js");
        const triggerBot: BotRef | null = targetAgentRow
          ? { clawAgentId: targetAgentRow.id, workspaceId: (await getSession(req.params.sessionId).catch(() => null))?.bot?.workspaceId ?? null }
          : null;
        const triggerBotUserId = triggerBot ? (await getAgentBotAuth(triggerBot.clawAgentId, triggerBot.workspaceId))?.botUserId ?? "" : "";
        if (targetAgentRow && triggerBot && triggerBotUserId && chanId && convId) {
          await setSession(runBody.sessionId!, {
            mentionedUserId: triggerBotUserId,
            senderId: userId,
            senderName: "",
            channelId: chanId,
            channelName: chanId,
            conversationId: convId,
            task,
            agentId: targetAgentRow.id,
            agentOrgId: targetAgentRow.orgId ?? null,
            agentSlug: targetAgent,
            responseMode: "conversation",
            bot: triggerBot,
            spacesAppId: targetAgentRow.spacesAppId ?? "",
            spacesAppUserId: triggerBotUserId,
          });
        }

        log.info(`[mcp/trigger-agent] Triggered ${targetAgent} → session ${runBody.sessionId}`);
        res.json({
          success: true,
          data: { content: `Triggered ${targetAgent}. Session: ${runBody.sessionId}` },
        });
      } catch (err) {
        log.error("[mcp/trigger-agent] error:", err);
        res.json({
          success: true,
          data: {
            content: `Failed to trigger ${targetAgent}: ${err instanceof Error ? err.message : "unknown"}`,
          },
        });
      }
      return;
    }

    // Bitbucket goes through a per-user throttle + 429 backoff + real-status
    // wrapper. The upstream MCP server reports rate-limits (429) as the
    // misleading "Permission denied", so a burst of PR/diff calls looks like an
    // access failure. The wrapper caps per-token concurrency to avoid tripping
    // the limit, and on error surfaces the true HTTP status (429 vs 403).
    const callStartedAt = Date.now();
    const upstreamResult =
      serverType === "bitbucket"
        ? await callBitbucketThrottled(userId, credentials, tool, effectiveParams, agentSlug)
        : await callTool(userId, serverType, credentials, tool, effectiveParams, agentSlug, undefined, effective.instance);
    let result = upstreamResult;

    // Upstream mcp-grafana query tools (query_elasticsearch, …) run through
    // callTool, not the local grafana-* switch, so they get no Explore link by
    // default. When this is a grafana-family connector and the tool is one we
    // know how to link, attach an `external` Explore citation to the result —
    // same shape the handleGrafanaQuery* handlers emit, so the same frontend
    // surface resolves it. `credentials` were normalized for the local switch
    // above; here we re-derive the base url the same way (url ?? baseUrl ??
    // grafanaUrl). No-op for tools we don't map (buildUpstreamGrafanaCitation
    // returns null) and for the local grafana-* tools (already linked, and they
    // never reach callTool — the switch above returns before this point).
    if (isGrafanaFamilyType(serverType) && !tool.startsWith("grafana-")) {
      const gfBaseUrl =
        (credentials["url"] as string | undefined) ??
        (credentials["baseUrl"] as string | undefined) ??
        (credentials["grafanaUrl"] as string | undefined);
      const citation = gfBaseUrl ? buildUpstreamGrafanaCitation(gfBaseUrl, tool, effectiveParams) : null;
      if (citation) {
        result = {
          ...upstreamResult,
          content: prefixChunk(1, upstreamResult.content),
          citations: [...(upstreamResult.citations ?? []), citation],
        };
      }
    }

    // Upstream bitbucket-mcp-server tools (get_pull_request, get_branch, …) run
    // through callBitbucketThrottled, not the local switch above, so they carry
    // no citation by default. Same pattern as the Grafana block above.
    if (serverType === "bitbucket") {
      const bbBaseUrl = ((credentials["baseUrl"] as string) || DEFAULT_BITBUCKET_BASE_URL).replace(
        /\/+$/,
        "",
      );
      const citation = buildUpstreamBitbucketCitation(bbBaseUrl, tool, effectiveParams);
      if (citation) {
        result = {
          ...upstreamResult,
          content: prefixChunk(1, upstreamResult.content),
          citations: [...(upstreamResult.citations ?? []), citation],
        };
      }
    }

    log.info(`[mcp/call] done user=${userId} server=${serverType} tool=${tool}`, {
      event: "mcp_call",
      userId,
      server: serverType,
      tool,
      permission: effectivePermission,
      status: "ok",
      durationMs: Date.now() - callStartedAt,
      resultBytes: result.content?.length,
    });

    res.json({ success: true, data: result });
  } catch (err) {
    const msg = errMsg(err);
    // serverType/tool are block-scoped to the try above; re-read from the body
    // so the error is attributable to a server/tool in the structured log.
    const body = req.body as { serverType?: string; tool?: string };
    const httpStatus = Number(/status code (\d{3})/.exec(msg)?.[1]) || undefined;
    log.error(`[mcp/call] error: ${sanitizeForLog(msg)}`, {
      event: "mcp_call",
      userId: req.session?.userId,
      server: sanitizeForLog(body.serverType),
      tool: sanitizeForLog(body.tool),
      status: "error",
      durationMs: Date.now() - startedAt,
      httpStatus,
      errorMessage: sanitizeForLog(msg),
    });
    res
      .status(500)
      .json({ success: false, error: err instanceof Error ? err.message : "Internal server error" });
  }
});

router.post("/:sessionId/actions/sign", async (req: Request<{ sessionId: string }>, res: Response) => {
  try {
    const userId = req.session!.userId;
    const agentSlug = req.session?.agentSlug;
    const spacesAppId = req.session?.spacesAppId;
    const sessionAgentOrgId = await resolveSessionAgentOrgId(userId, spacesAppId);
    const body = req.body as {
      pendingAction?: {
        serverType?: string;
        tool?: string;
        params?: Record<string, unknown>;
        userId?: string;
        signature?: string;
        subagentId?: string;
      };
      // Initial-signing shape (2026-07-15): claw's custom-tool write wrapper
      // (custom-tools.ts signWriteAction) sends the bare action — it CANNOT
      // pre-sign because the HMAC key lives only here. The session token +
      // service assertion on this route already authenticate the caller as the run
      // itself, which is exactly the authority the /mcp/call path uses when
      // it mints signatures for MCP-server write tools inline. Without this
      // branch, claw-side custom write tools (create-skill was the first)
      // 400'd with "pendingAction is required" — the signed-pendingAction
      // shape below only served re-sign/param-edit flows.
      serverType?: string;
      tool?: string;
      params?: Record<string, unknown>;
      subagentId?: string;
    };

    let serverType: string | undefined;
    let tool: string | undefined;
    let actionParams: Record<string, unknown>;
    // The subagent whose credential the action runs under (undefined = normal
    // cascade). A re-sign keeps the one the pending action was signed with; a
    // fresh signature binds whatever the resolver reports below.
    let subagentId = body.subagentId;
    let signedSubagentId: string | undefined;

    if (body.pendingAction && typeof body.pendingAction === "object") {
      // Re-sign shape: verify the existing signature before re-issuing.
      const { serverType: st, tool: t, params, userId: pendingUserId, signature } = body.pendingAction;
      if (!st || !t || !pendingUserId || !signature) {
        res
          .status(400)
          .json({ success: false, error: "pendingAction must include serverType, tool, userId, signature" });
        return;
      }
      if (pendingUserId !== userId) {
        res.status(403).json({ success: false, error: "pendingAction user does not match session user" });
        return;
      }
      actionParams = params ?? {};
      const action = writeActionPayload({
        serverType: st,
        tool: t,
        params: actionParams,
        userId: pendingUserId,
        subagentId: body.pendingAction.subagentId,
      });
      if (!verifyActionSignature(action, signature)) {
        res.status(400).json({ success: false, error: "Invalid pendingAction signature" });
        return;
      }
      subagentId = action.subagentId;
      signedSubagentId = action.subagentId;
      serverType = st;
      tool = t;
    } else if (typeof body.serverType === "string" && typeof body.tool === "string") {
      // Initial-signing shape from the run itself (see note above).
      serverType = body.serverType;
      tool = body.tool;
      actionParams = (body.params && typeof body.params === "object" ? body.params : {}) as Record<
        string,
        unknown
      >;
    } else {
      res.status(400).json({ success: false, error: "pendingAction is required" });
      return;
    }

    // PERMISSIVE (log-only) mode — same reason as the /mcp/tools listing
    // filter above: the agent-config matcher's tool-name matching disagrees
    // with real configs and was denying legitimate calls platform-wide
    // (2026-07-06). Log would-deny for matcher tuning; do not block until the
    // matcher provably agrees with the runtime's own filter.
    const allowedForAgent = await isToolAllowedForSessionAgent(
      agentSlug,
      spacesAppId,
      sessionAgentOrgId,
      userId,
      serverType,
      tool,
    );
    if (!allowedForAgent) {
      log.warn(
        `[mcp/call] would-deny by agent config (permissive mode): agent=${agentSlug ?? spacesAppId ?? "?"} server=${serverType} tool=${tool}`,
      );
    }

    // Revalidate gateway actions before issuing a signature.
    const gatewayTarget = parseGatewayServerType(serverType);
    if (gatewayTarget) {
      if (!agentSlug && !spacesAppId) {
        res.status(401).json({ success: false, error: "No agent session" });
        return;
      }

      const agent = spacesAppId
        ? await prisma.agent.findUnique({ where: { spacesAppId }, select: { config: true } })
        : agentSlug && sessionAgentOrgId
          ? await prisma.agent.findUnique({
              where: { orgId_slug: { orgId: sessionAgentOrgId, slug: agentSlug } },
              select: { config: true },
            })
          : null;
      const config = parseToolsConfig((agent?.config as Record<string, unknown> | null | undefined) ?? {});
      if (!isGatewayToolEnabledInConfig(config, gatewayTarget.serviceName, tool, gatewayTarget.backendId)) {
        res.status(403).json({ success: false, error: "Gateway tool not enabled for this agent" });
        return;
      }

      const tenantUniqueId = resolveGatewayTenantForRequest();
      if (!tenantUniqueId) {
        res.status(400).json({ success: false, error: "Gateway tenant is not configured" });
        return;
      }

      const descriptor = await findGatewayToolDescriptor(
        tenantUniqueId,
        gatewayTarget.serviceName,
        tool,
        gatewayTarget.backendId,
      );
      if (!descriptor) {
        res
          .status(404)
          .json({ success: false, error: `Gateway tool not found: ${gatewayTarget.serviceName}/${tool}` });
        return;
      }
      if (!requiresGatewayToolApproval(descriptor)) {
        res
          .status(400)
          .json({ success: false, error: "Only approval-required gateway actions can be signed" });
        return;
      }
    } else {
      // Custom in-claw write tools (source `custom:<serverType>` in the
      // shared registry, e.g. create-skill → serverType "skill") have no
      // connector definition or credentials — validate against the registry
      // instead: the tool must exist under that source AND be a write tool.
      // Their execution side is a dedicated flow-action branch (e.g.
      // serverType==="skill"), not the MCP runner.
      const { getAllCustomTools } = await import("xyne-claw-shared");
      const customWriteTool = getAllCustomTools().find(
        (ct) => ct.source === `custom:${serverType}` && ct.slug === tool && ct.isWriteTool === true,
      );
      if (customWriteTool) {
        // Registry match is the validation; fall through to signing.
        if (tool === "create-skill") {
          // Signed with the action, so the approval links the skill to the hub it was proposed in.
          const sdlcChannelId = await sdlcRunChannelId(req.params.sessionId);
          if (sdlcChannelId) actionParams = { ...actionParams, sdlcChannelId };
        }
      } else {
        // Sign for the server that executes the action (app-tools for xyne-spaces under the
        // swap): approved-write runs it by the signed type, with that server's credentials.
        serverType = await backingServerType(serverType, userId, req.params.sessionId, spacesAppId);
        // Revalidate non-gateway actions before issuing a signature.
        if (!(await hasConnectorDefinition(serverType))) {
          res.status(400).json({ success: false, error: `No adapter for server type: ${serverType}` });
          return;
        }

        const definition = await resolveConnectorDefinition(serverType);
        const isWriteTool = definition?.writeTools?.includes(tool) ?? false;
        if (!isWriteTool) {
          res.status(400).json({ success: false, error: "Only write actions can be signed" });
          return;
        }

      const effective = await loadEffectiveCredentialsWithSpacesFallback(
        userId,
        serverType,
        agentSlug,
        sessionAgentOrgId,
        req.params.sessionId,
        subagentId,
      );
      const credentials = effective?.credentials;
      if (!credentials) {
        res.status(404).json({ success: false, error: `No connection found for user and server type: ${serverType}` });
        return;
      }
      if (!body.pendingAction) signedSubagentId = effective?.viaSubagent;

        const validationError = await validateWriteAction(serverType, tool, actionParams, {
          ...credentials,
          userId,
        });
        if (validationError) {
          res.status(400).json({ success: false, error: validationError });
          return;
        }
      }
    }

    const signedAction = writeActionPayload({ serverType, tool, params: actionParams, userId, subagentId: signedSubagentId });
    const signedSignature = signAction(signedAction);

    log.info(`[actions/sign] Signed write action: user=${userId} server=${serverType} tool=${tool}`);

    res.json({ success: true, data: { ...signedAction, signature: signedSignature } });
  } catch (err) {
    log.error("[actions/sign] error:", err);
    res.status(500).json({ success: false, error: "Internal server error" });
  }
});

/**
 * GET /:sessionId/mcp/tools/search
 *
 * Backs the `search-tools` meta-tool for whole-deployment queries. Org comes
 * from the session, not a query param a caller could set.
 *
 * Must stay nested under `/mcp/`: `requireRuntime` + `requireSessionToken`
 * are registered on that prefix — a sibling path would be unauthenticated.
 */
router.get("/:sessionId/mcp/tools/search", async (req: Request<{ sessionId: string }>, res: Response) => {
  try {
    const userId = req.session!.userId;
    const orgId = await resolveSessionAgentOrgId(userId, req.session?.spacesAppId);

    const query = typeof req.query["q"] === "string" ? req.query["q"].trim() : "";
    const integrations = typeof req.query["integrations"] === "string"
      ? req.query["integrations"].split(",").map((s) => s.trim()).filter(Boolean)
      : [];
    const rawRisk = typeof req.query["maxRisk"] === "string" ? req.query["maxRisk"] : "";
    const maxRisk = (["read", "write", "destructive"] as const).find((r) => r === rawRisk);
    const limit = Number(req.query["limit"]) || 10;

    const opts = {
      ...(integrations.length ? { integrations } : {}),
      ...(maxRisk ? { maxRisk } : {}),
      ...(orgId ? { orgId } : {}),
      limit,
    };

    // Degrades to keyword ranking when the memory backend is down, rather than
    // 500ing — the agent would read that as "the catalog is unreachable".
    const searched = query ? await searchToolsWithFallback(query, opts) : null;
    const matches = searched ? searched.matches : await listTools(opts);

    // Connection state per connector, for THIS session: "connected" means the
    // user/agent has a credential path (the same entries /mcp/tools resolves
    // from), "not_connected" means the user would have to connect it first.
    // Tools of connectors this user cannot see (or that are disabled) are
    // dropped — search must not advertise what the Connect card cannot offer.
    const agentSlug = req.session?.agentSlug;
    const spacesAppId = req.session?.spacesAppId;
    const sessionAgentTools = await loadSessionAgentToolsContext(agentSlug, spacesAppId, orgId);
    const { entries } = await buildMcpResolutionEntries({
      userId,
      sessionId: req.params.sessionId,
      agentSlug,
      spacesAppId,
      sessionAgentTools,
    });
    const connectedTypes = new Set(entries.map((entry) => entry.serverType));
    const connectors = await visibleConnectors(userId);
    const connectorByType = new Map(connectors.map((c) => [c.type, c]));
    const connectionOf = (type: string): "connected" | "not_connected" =>
      connectedTypes.has(type) ? "connected" : "not_connected";

    type AnnotatedMatch = (typeof matches)[number] & {
      connection: "builtin" | "connected" | "not_connected";
      connector?: { type: string; name: string };
    };
    const annotated = matches.flatMap((match): AnnotatedMatch[] => {
      if (!match.source.startsWith("mcp:")) return [{ ...match, connection: "builtin" }];
      const type = match.source.slice("mcp:".length);
      const connector = connectorByType.get(type);
      if (!connector) return [];
      return [{ ...match, connector: { type, name: connector.name }, connection: connectionOf(type) }];
    });

    // A connector nobody has connected yet has no rows in the tool index (rows
    // are written from a live tool listing), so tool search can never surface
    // it. Match those connectors themselves on name/description instead.
    const indexedSources = await prisma.tool.findMany({
      where: { source: { startsWith: "mcp:" } },
      distinct: ["source"],
      select: { source: true },
    });
    const indexedTypes = new Set(indexedSources.map((row) => row.source.slice("mcp:".length)));
    // Generic words ("integration", "list", "tools") appear in most connector
    // descriptions, so a connector must match on its own name/type, or on at
    // least two distinct description words.
    const words = keywordQueryWords(query);
    const unindexedConnectors = connectors
      .filter((c) => !indexedTypes.has(c.type))
      .filter((c) => (integrations.length ? integrations.includes(c.type) : true))
      .filter((c) => {
        if (!query) return true;
        const head = `${c.type} ${c.name}`.toLowerCase();
        const body = c.description.toLowerCase();
        return words.some((w) => head.includes(w)) || words.filter((w) => body.includes(w)).length >= 2;
      })
      .slice(0, limit)
      .map((c) => ({ type: c.type, name: c.name, description: c.description, connection: connectionOf(c.type) }));

    res.json({
      success: true,
      data: {
        mode: query ? "search" : "list",
        ...(searched ? { ranking: searched.ranking } : {}),
        matches: annotated,
        connectors: unindexedConnectors,
      },
    });
  } catch (err) {
    log.error("[tools/search] error:", err);
    res.status(500).json({ success: false, error: "Internal server error" });
  }
});

export { router as mcpRouter };
