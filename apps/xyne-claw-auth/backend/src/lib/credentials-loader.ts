/**
 * Effective MCP credential resolution. Resolution order (first hit wins):
 *
 *   0. subagent — SubagentMcpConnection, or the subagent's mcpInstanceMap
 *               routing to one agent instance. Only consulted when caller
 *               passes `subagentId` (a call from inside a subagent's run, or
 *               the approval of a write one queued).
 *   1. user   — UserMcpConnection, the runner's own: a run acts with its
 *               runner's own access. Skipped when the call names a server
 *               (an instance other than 'default', or the one a subagent's
 *               mcpInstanceMap routes to): the runner's one connection for
 *               the type may point at another, so the agent's row decides.
 *   2. agent  — AgentMcpConnection pinned by the agent owner: the shared
 *               token, for runners with no connection of their own.
 *               Only consulted when caller passes `agentSlug`.
 *               When caller also passes `instanceSlug`, the lookup is
 *               narrowed to that specific instance. Without it we pick
 *               the row keyed by slug='default' if present, otherwise
 *               the oldest instance — matches single-instance behaviour.
 *   3. user   — the runner's own, when step 1 was skipped.
 *   4. global — GlobalMcpCredentials when McpServer.allowGlobalFallback.
 *               Org-scoped: the row of the agent's org, else the user's org.
 *
 * Most callers should use
 *   `loadEffectiveCredentials(userId, serverType, agentSlug?, instanceSlug?)`
 * instead of querying connection tables directly. The returned `connectionId`
 * is a stable string usable for cache keys / logging — `agent:<connId>`,
 * `<userConn cuid>`, or `global:<mcpServerId>:<orgId>` depending on
 * the hit.
 *
 * A stored row always comes back by handle (`sealed`), never opened: claw-auth never opens a
 * person's MCP connection (lib/mcp-credential-vault.ts). The data plane opens it for the call it
 * makes and refreshes an expiring OAuth token there. Only the credentials claw-auth issues
 * itself (Spaces agent and bot tokens, deployment env connectors) come back in `credentials`.
 */

import { EXTRA_CONNECTORS } from "../mcp/extra-connectors.js";
import { prisma } from "../db.js";
import { errMsg } from "./errors.js";
import { sealedMcpCredential, type McpRowRef, type SealedMcpCredential } from "./mcp-credential-vault.js";
import { CONFIG } from "../config.js";
import { getWorkspaceIdForUser } from "./spaces-db.js";
import { clawAgentIdForSlug, resolveAgentSpacesAuth } from "../surfaces/spaces/user-auth.js";

// google / microsoft: per-user OAuth connectors, never agent-pinned or global.
import { OAUTH_SERVER_TYPES as STDIO_OAUTH_SERVER_TYPES } from "./oauth-server-types.js";

import { createLogger } from "../logger.js";
import { SPACES_SESSION_CREDENTIAL_SERVER_TYPES } from "./spaces-session-server-types.js";
import { getAgentBotAuth } from "./spaces-bot.js";
const log = createLogger("credentials-loader");

export interface EffectiveCredentials {
  source: "subagent" | "agent" | "user" | "global";
  connectionId: string;
  credentials: Record<string, unknown>;
  /** True iff the user owns this connection (admin/health code uses this to
   *  avoid mutating global creds on a per-user code path). False for both
   *  agent-pinned and global creds. */
  isUserOwned: boolean;
  instance?: string;
  /** The subagent that determined this credential — its own pinned connection,
   *  or its mcpInstanceMap routing to one agent instance. A write queued under
   *  it binds this id into its signature, so the approval resolves the same
   *  identity instead of falling back to the parent agent's. */
  viaSubagent?: string;
  /**
   * A stored row by handle, for the data plane to open; `credentials` is then empty. Unset
   * for the credentials claw-auth issues itself.
   */
  sealed?: SealedMcpCredential & { ref: McpRowRef };
}

/**
 * A stored row by handle. Null for a row still on claw-auth's own key (written before the
 * vault): nothing here opens one; the person reconnects.
 */
async function rowCredentials(
  ref: McpRowRef,
  row: { id: string; encryptedCreds: string; iv: string | null; authTag: string | null },
): Promise<Pick<EffectiveCredentials, "credentials" | "sealed"> | null> {
  const sealed = await sealedMcpCredential(ref, row);
  if (sealed) return { credentials: {}, sealed: { ...sealed, ref } };
  log.error(`[creds-loader] ${ref.kind} connection ${row.id} is not vault-sealed; it must be reconnected`);
  return null;
}

/** The runner's own connection, when it is usable (a sealed row); null otherwise. */
async function ownConnection(userId: string, serverType: string): Promise<EffectiveCredentials | null> {
  const userConn = await prisma.userMcpConnection.findFirst({ where: { userId, mcpServer: { type: serverType } } });
  if (!userConn) return null;
  const loaded = await rowCredentials({ kind: "user", userId, mcpServerId: userConn.mcpServerId }, userConn);
  if (!loaded) return null;
  log.info(`[creds-loader] ${serverType} userId=${userId} → user-row hit ahead of the agent (connId=${userConn.id})`);
  return { source: "user", connectionId: userConn.id, ...loaded, isUserOwned: true };
}

async function subagentInstanceFor(
  subagentId: string,
  serverType: string,
  orgId: string,
): Promise<string | undefined> {
  const row = await prisma.subagentDefinition.findFirst({
    where: { id: subagentId, orgId },
    select: { mcpInstanceMap: true },
  });
  const map = row?.mcpInstanceMap;
  if (!map || typeof map !== "object" || Array.isArray(map)) return undefined;
  const slug = (map as Record<string, unknown>)[serverType];
  return typeof slug === "string" && slug.trim() ? slug.trim() : undefined;
}

/**
 * Server types whose `source: "user"` is the AMBIENT operating credential of
 * every run (the user's Spaces session token), NOT a private third-party
 * credential the user personally connected. The admin "All Runs" ACL must NOT
 * hide a run merely for using these — virtually every spaces-agent run reads
 * Spaces, so counting it would hide almost everything and defeat the feature.
 */
export const AMBIENT_USER_CREDENTIAL_SERVER_TYPES = new Set([
  "xyne-spaces",
  "xyne-dashboard",
]);

/**
 * True when an effective credential is a PRIVATE per-user credential whose use
 * should hide the run from OTHER admins in "All Runs" — i.e. source is "user"
 * AND it isn't the ambient Spaces session (Google/Microsoft/Bitbucket and other
 * personally-connected connectors qualify; the baseline Spaces token does not).
 * Single source of truth for every markUsedUserToken call site.
 */
export function isPrivateUserCredential(serverType: string, source: EffectiveCredentials["source"]): boolean {
  return source === "user" && !AMBIENT_USER_CREDENTIAL_SERVER_TYPES.has(serverType);
}

async function resolveSpacesAppToolsWorkspaceId(
  userId: string,
  orgId: string,
  agentSlug: string,
  workspaceHint?: string | null,
): Promise<string | null> {
  const userWorkspaceId = await getWorkspaceIdForUser(userId, "mcp-runner", workspaceHint).catch(() => null);
  if (userWorkspaceId) return userWorkspaceId;

  const links = await prisma.surfaceTenantLink.findMany({
    where: { surfaceType: "spaces", orgId },
    select: { surfaceTenantId: true },
    take: 2,
  });
  if (links.length === 1) {
    const workspaceId = links[0]!.surfaceTenantId;
    log.info(
      `[creds-loader] xyne-spaces-app-tools userId=${userId} agent=${agentSlug} → resolved workspaceId=${workspaceId} from agent org surface_tenant_links`,
    );
    return workspaceId;
  }
  if (links.length > 1) {
    log.warn(
      `[creds-loader] xyne-spaces-app-tools userId=${userId} agent=${agentSlug} → ambiguous spaces surface_tenant_links orgId=${orgId}`,
    );
  }
  return null;
}

/** Synthesize EffectiveCredentials for the Spaces-session-backed server types
 *  (xyne-spaces, xyne-dashboard): the run's agent acting for the user through
 *  the agent's app token (lib/spaces-agent-client.ts). The agent is the
 *  `agentSlug` in scope, in `agentOrgId` (else the user's org). Returns null
 *  with no agent in scope or when Spaces won't let the agent act for the user.
 *  `workspaceHint` disambiguates users holding two Spaces memberships. */
async function liveSpacesCredentials(
  userId: string,
  workspaceHint?: string | null,
  agentSlug?: string,
  agentOrgId?: string,
): Promise<EffectiveCredentials | null> {
  if (!agentSlug) return null;
  const orgId = agentOrgId
    ?? (await prisma.user.findUnique({ where: { id: userId }, select: { orgId: true } }).catch(() => null))?.orgId
    ?? undefined;
  const clawAgentId = await clawAgentIdForSlug(agentSlug, orgId);
  if (!clawAgentId) return null;
  const live = await resolveAgentSpacesAuth({ clawAgentId, userId, workspaceId: workspaceHint ?? null, caller: "mcp-runner" });
  if (!live) return null;
  return {
    source: "user",
    connectionId: `spaces-agent:${clawAgentId}:${userId}`,
    credentials: {
      url: CONFIG.spacesInternalUrl,
      agentToken: live.agentToken,
      workspaceId: live.workspaceId,
      // The runner keys the child by the agent's app and re-resolves the token
      // through clawAgentId on every call (tokens refresh every ~9 min).
      agentAppId: live.appId,
      clawAgentId,
      userId,
    },
    isUserOwned: true,
  };
}

/**
 * A connector an admin switched off (its McpServer row has `enabled: false`) resolves no
 * credentials for anyone, so no run can call it until it is switched back on. Connectors
 * with no row (code-defined ones) are never switched off here.
 */
export async function isConnectorSwitchedOff(serverType: string): Promise<boolean> {
  const server = await prisma.mcpServer.findUnique({ where: { type: serverType }, select: { enabled: true } });
  return server?.enabled === false;
}

export async function loadEffectiveCredentials(
  userId: string,
  serverType: string,
  agentSlug?: string,
  instanceSlug?: string,
  agentOrgId?: string,
  subagentId?: string,
  workspaceHint?: string | null,
): Promise<EffectiveCredentials | null> {
  if (await isConnectorSwitchedOff(serverType)) {
    log.info(`[creds-loader] ${serverType} userId=${userId} → connector switched off`);
    return null;
  }

  // google / microsoft: per-user OAuth connectors, never agent-pinned or global.
  // Short-circuits before the agent/user/global cascade since these creds only
  // ever live on the user's OAuth connection row (the data plane refreshes them).
  if (STDIO_OAUTH_SERVER_TYPES.has(serverType)) {
    const userConn = await prisma.userMcpConnection.findFirst({ where: { userId, mcpServer: { type: serverType } } });
    if (!userConn) {
      log.info(`[creds-loader] ${serverType} userId=${userId} → no OAuth connection`);
      return null;
    }
    const loaded = await rowCredentials({ kind: "user", userId, mcpServerId: userConn.mcpServerId }, userConn);
    return loaded ? { source: "user", connectionId: userConn.id, ...loaded, isUserOwned: true } : null;
  }

  // xyne-dashboard: the dashboard-ai agent's dedicated server. Same
  // live-session synthesis as xyne-spaces, but it must short-circuit BEFORE
  // the agent-pin cascade: the seeded AgentMcpConnection row (needed so
  // /mcp/tools lists the server for the agent) carries EMPTY creds by design,
  // and returning those would spawn the child with no url/token.
  if (serverType === "xyne-dashboard") {
    const live = await liveSpacesCredentials(userId, workspaceHint, agentSlug, agentOrgId);
    if (live) return live;
    log.info(`[creds-loader] xyne-dashboard userId=${userId} agent=${agentSlug ?? "(none)"} → no Spaces agent auth`);
    return null;
  }

  // xyne-spaces-app-tools: resolved HERE, before the agent-pin cascade. The
  // adapter declares credentialFields: [] — there is no per-user or per-agent
  // secret to store — but an AgentMcpConnection row is still seeded for the
  // agent so /mcp/tools lists the server in the picker, and that row carries
  // EMPTY creds by design. Resolving it through the cascade would spawn the
  // child with no url and no token, and every Spaces call (including
  // apps-send-message) fails with "Spaces base URL is not configured".
  // Same short-circuit, same reason, as xyne-dashboard above.
  //
  // The MCP server runs as the AGENT'S bot (a short-lived bot token for the
  // agent in this workspace; lib/spaces-bot.ts).
  // We resolve using the agent in scope so cross-agent calls don't leak the
  // wrong bot's token. If no agentSlug is in context (admin / health-check
  // paths) we have no agent identity to act as — return null and let the
  // caller decide what to do.
  if (serverType === "xyne-spaces-app-tools") {
    if (!agentSlug) {
      log.info(`[creds-loader] xyne-spaces-app-tools userId=${userId} → no agentSlug in context; cannot resolve app_token`);
      return null;
    }
    const credOrgId = agentOrgId
      ?? (await prisma.user.findUnique({ where: { id: userId }, select: { orgId: true } }))?.orgId
      ?? undefined;
    if (!credOrgId) {
      log.info(`[creds-loader] xyne-spaces-app-tools userId=${userId} agent=${agentSlug} → no org context; cannot resolve app_token`);
      return null;
    }
    const agent = await prisma.agent.findUnique({
      where: { orgId_slug: { orgId: credOrgId, slug: agentSlug } },
    });
    if (agent) {
      const hintWorkspaceId = await resolveSpacesAppToolsWorkspaceId(userId, credOrgId, agentSlug, workspaceHint);
      const bot = await getAgentBotAuth(agent.id, hintWorkspaceId ?? null);
      if (bot) {
        log.info(`[creds-loader] xyne-spaces-app-tools userId=${userId} agent=${agentSlug} → bot token workspaceId=${bot.workspaceId}`);
        return {
          source: "agent",
          connectionId: `app-tools:${agent.id}`,
          credentials: {
            url: CONFIG.spacesInternalUrl,
            // 10-minute bot token, re-resolved per call; the runner respawns the
            // child when it rotates.
            app_token: bot.token,
            // Identity the app-mode registry tools act as (spaces-whoami etc.).
            userId: bot.botUserId,
            workspaceId: bot.workspaceId,
          },
          isUserOwned: false,
        };
      }
    }
    log.info(`[creds-loader] xyne-spaces-app-tools userId=${userId} agent=${agentSlug} → agent not added to this Spaces workspace; cannot resolve`);
    return null;
  }


  let agentInstance = instanceSlug;
  let instanceFromSubagent = false;
  if (subagentId) {
    const subagentOrgScope = agentOrgId
      ?? (await prisma.user.findUnique({ where: { id: userId }, select: { orgId: true } }))?.orgId
      ?? undefined;
    let subConn = null;
    if (subagentOrgScope) {
      if (instanceSlug) {
        subConn = await prisma.subagentMcpConnection.findFirst({
          where: {
            subagentDefinitionId: subagentId,
            subagent: { orgId: subagentOrgScope },
            mcpServer: { type: serverType },
            slug: instanceSlug,
          },
        });
      } else {
        subConn = await prisma.subagentMcpConnection.findFirst({
          where: {
            subagentDefinitionId: subagentId,
            subagent: { orgId: subagentOrgScope },
            mcpServer: { type: serverType },
            slug: "default",
          },
        });
        if (!subConn) {
          subConn = await prisma.subagentMcpConnection.findFirst({
            where: {
              subagentDefinitionId: subagentId,
              subagent: { orgId: subagentOrgScope },
              mcpServer: { type: serverType },
            },
            orderBy: { createdAt: "asc" },
          });
        }
      }
    }
    if (subConn) {
      try {
        const loaded = await rowCredentials(
          { kind: "subagent", subagentDefinitionId: subConn.subagentDefinitionId, mcpServerId: subConn.mcpServerId, slug: subConn.slug },
          subConn,
        );
        if (!loaded) throw new Error("not vault-sealed");
        log.info(
          `[creds-loader] ${serverType} userId=${userId} subagent=${subagentId} instance=${subConn.slug} nonOverridable=${subConn.nonOverridable} → subagent hit (connId=${subConn.id})`,
        );
        return {
          source: "subagent",
          connectionId: subConn.id,
          ...loaded,
          isUserOwned: false,
          instance: `subagent:${subConn.id}`,
          viaSubagent: subagentId,
        };
      } catch (err) {
        // A pinned-but-unusable credential is a config error. When the pin
        // is non-overridable we must NOT fall through to a weaker identity —
        // that would silently defeat the "cannot be overridden" contract — so
        // we fail the resolution. A soft pin falls through to the cascade.
        log.error(`[creds-loader] ${serverType} subagent=${subagentId} → unusable: ${errMsg(err)}`);
        if (subConn.nonOverridable) return null;
      }
    }
    if (!subConn && !agentInstance && subagentOrgScope) {
      agentInstance = await subagentInstanceFor(subagentId, serverType, subagentOrgScope);
      instanceFromSubagent = agentInstance !== undefined;
    }
  }

  // 1. The runner's own connection, ahead of the agent's pinned one, unless the call names a
  //    server. Spaces-session and deployment-env connectors never use a user row.
  const namesServer = instanceFromSubagent || (!!instanceSlug && instanceSlug !== "default");
  if (
    agentSlug &&
    !namesServer &&
    !SPACES_SESSION_CREDENTIAL_SERVER_TYPES.has(serverType) &&
    EXTRA_CONNECTORS.envCredentials(serverType) === undefined
  ) {
    const own = await ownConnection(userId, serverType);
    if (own) return own;
  }

  // 2. The agent's pinned (shared) connection. Only checked if the caller
  //    provided an agentSlug (i.e. the call is happening inside an agent's
  //    session — direct admin/health calls pass undefined and skip this).
  if (agentSlug) {
    const resolvedAgentOrgId = agentOrgId
      ?? (await prisma.user.findUnique({ where: { id: userId }, select: { orgId: true } }))?.orgId
      ?? undefined;
    const agentWhere = resolvedAgentOrgId
      ? { slug: agentSlug, orgId: resolvedAgentOrgId }
      : { id: "__missing_agent_org__" };
    // Multi-instance lookup. When `instanceSlug` is set, we narrow to that
    // specific row (the runner uses this when spawning per-instance MCP
    // processes — see mcp/runner.ts). Without it we fall back to the
    // 'default' slug (single-instance / pre-migration semantics) and then
    // to the oldest row, so legacy callers keep working until they're
    // explicitly migrated to pass instance slugs.
    let agentConn = null;
    if (agentInstance) {
      agentConn = await prisma.agentMcpConnection.findFirst({
        where: {
          agent: agentWhere,
          mcpServer: { type: serverType },
          slug: agentInstance,
        },
      });
    } else {
      agentConn = await prisma.agentMcpConnection.findFirst({
        where: {
          agent: agentWhere,
          mcpServer: { type: serverType },
          slug: "default",
        },
      });
      if (!agentConn) {
        agentConn = await prisma.agentMcpConnection.findFirst({
          where: { agent: agentWhere, mcpServer: { type: serverType } },
          orderBy: { createdAt: "asc" },
        });
      }
    }
    if (agentConn) {
      const loaded = await rowCredentials(
        { kind: "agent", agentId: agentConn.agentId, mcpServerId: agentConn.mcpServerId, slug: agentConn.slug },
        agentConn,
      );
      if (!loaded) return null;
      log.info(
        `[creds-loader] ${serverType} userId=${userId} agent=${agentSlug} instance=${agentConn.slug} → agent hit (connId=${agentConn.id})`,
      );
      return {
        source: "agent",
        connectionId: agentConn.id,
        ...loaded,
        isUserOwned: false,
        instance: agentConn.slug,
        ...(instanceFromSubagent && subagentId ? { viaSubagent: subagentId } : {}),
      };
    }
  }
  // A subagent routed to one agent instance must never land on a weaker
  // identity: not when that instance is gone, and not when the caller has no
  // agent in scope to look it up on.
  if (instanceFromSubagent) {
    log.warn(
      `[creds-loader] ${serverType} userId=${userId} agent=${agentSlug ?? "(none)"} subagent=${subagentId} instance=${agentInstance} → mapped connection not found`,
    );
    return null;
  }

  // Spaces-session servers (xyne-spaces, xyne-dashboard): ONLY the run's agent
  // as its bot (the agent's app token). No cached copy of the
  // user's Spaces credentials (userMcpConnection) and no global fallback: if
  // no agent is in scope or Spaces won't let it act for the user, there is no
  // connection.
  if (SPACES_SESSION_CREDENTIAL_SERVER_TYPES.has(serverType)) {
    const live = await liveSpacesCredentials(userId, workspaceHint, agentSlug, agentOrgId);
    if (live) return live;
    log.info(`[creds-loader] ${serverType} userId=${userId} agent=${agentSlug ?? "(none)"} → no agent auth; no connection`);
    return null;
  }

  // Connectors whose credentials come from deployment env (mcp/extra-connectors.ts).
  const envCreds = EXTRA_CONNECTORS.envCredentials(serverType);
  if (envCreds !== undefined) {
    if (!envCreds) {
      log.info(`[creds-loader] ${serverType} userId=${userId} → not configured in this deployment`);
      return null;
    }
    log.info(`[creds-loader] ${serverType} userId=${userId} → global env`);
    return { source: "global", connectionId: envCreds.connectionId, credentials: envCreds.credentials, isUserOwned: false };
  }

  const userConn = await prisma.userMcpConnection.findFirst({
    where: { userId, mcpServer: { type: serverType } },
    include: { mcpServer: true },
  });

  log.info(`[creds-loader] enter ${serverType} userId=${userId} userConnFound=${!!userConn}`);

  if (userConn) {
    const loaded = await rowCredentials({ kind: "user", userId, mcpServerId: userConn.mcpServerId }, userConn);
    if (!loaded) return null;
    log.info(`[creds-loader] ${serverType} userId=${userId} → user-row hit (connId=${userConn.id})`);
    return { source: "user", connectionId: userConn.id, ...loaded, isUserOwned: true };
  }

  const server = await prisma.mcpServer.findUnique({
    where: { type: serverType },
  });

  if (!server || !server.allowGlobalFallback) {
    // xyne-spaces already had its live-first chance above, so reaching here
    // means both the live read and the cached userMcpConnection failed.
    // Other server types just fall through.
    return null;
  }

  // Global creds are org-scoped: the row of the agent's org, falling back to
  // the calling user's org. Lets two orgs run the same server type with
  // different shared credentials (e.g. per-org GitHub bot PATs). Every row
  // belongs to an org (the old deployment-wide default was copied per org).
  const credOrgId = agentOrgId
    ?? (await prisma.user.findUnique({ where: { id: userId }, select: { orgId: true } }))?.orgId
    ?? null;
  const globalCreds = credOrgId
    ? await prisma.globalMcpCredentials.findFirst({ where: { mcpServerId: server.id, orgId: credOrgId } })
    : null;

  if (!globalCreds) return null;

  const loaded = await rowCredentials({ kind: "global", orgId: globalCreds.orgId, mcpServerId: server.id }, globalCreds);
  if (!loaded) return null;
  log.info(`[creds-loader] ${serverType} userId=${userId} → global hit (org=${credOrgId})`);
  return {
    source: "global",
    connectionId: `global:${server.id}:${credOrgId}`,
    ...loaded,
    isUserOwned: false,
  };
}
