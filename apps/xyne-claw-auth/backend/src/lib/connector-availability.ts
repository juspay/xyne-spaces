import { prisma } from "../db.js";
import { createLogger } from "../logger.js";
import { isOAuthConnector } from "../routes/oauth-token.js";
import { alwaysOnTypes, isOffInOrg } from "./deployment-connectors.js";
import { SPACES_SERVERS, SPACES_SESSION_CREDENTIAL_SERVER_TYPES } from "./spaces-session-server-types.js";

const log = createLogger("connector-availability");

/**
 * Whether a run may fall back to its org's own credentials for a connector (GlobalMcpCredentials):
 * an org's row for it is that org's opt-in. Never for a connector that uses each person's own login
 * (OAuth, the Spaces session): those are only ever the person's own.
 */
export function orgCredentialsFallBack(type: string, isOauth?: boolean): boolean {
  return !isOAuthConnector(type, isOauth) && !SPACES_SESSION_CREDENTIAL_SERVER_TYPES.has(type);
}

/** The connectors `orgId` has without connecting, of those `where` picks. */
async function alwaysOn(orgId: string | null, where: { id: { in: string[] } } | { type: { in: string[] } }): Promise<Array<{ id: string; type: string }>> {
  const types = alwaysOnTypes(orgId);
  if (types.length === 0) return [];
  return prisma.mcpServer.findMany({ where: { AND: [where, { type: { in: types }, enabled: true }] }, select: { id: true, type: true } });
}

export interface ConnectorAvailability {
  personal: Set<string>;
  org: Set<string>;
  agent: Set<string>;
}

export interface AgentScope {
  agentSlug?: string | undefined;
  agentOrgId?: string | null | undefined;
}

export async function availabilityForServerIds(
  userId: string,
  serverIds: string[],
  scope: AgentScope = {},
): Promise<ConnectorAvailability> {
  if (serverIds.length === 0) return { personal: new Set(), org: new Set(), agent: new Set() };

  const orgId =
    (await prisma.user.findUnique({ where: { id: userId }, select: { orgId: true } }))?.orgId ?? null;
  const agentOrgId = scope.agentOrgId ?? orgId;

  const [on, personal, shared, agentConns] = await Promise.all([
    alwaysOn(agentOrgId, { id: { in: serverIds } }),
    prisma.userMcpConnection.findMany({
      where: { userId, mcpServerId: { in: serverIds } },
      select: { mcpServerId: true },
    }),
    // Mirrors credentials-loader: the run's org's own row (the agent's org, else the user's).
    // Another org's row must not read as covered here.
    agentOrgId
      ? prisma.mcpServer.findMany({
          where: { id: { in: serverIds }, globalCredentials: { some: { orgId: agentOrgId } } },
          select: { id: true, type: true, isOauth: true },
        })
      : Promise.resolve([] as Array<{ id: string; type: string; isOauth: boolean }>),
    scope.agentSlug && agentOrgId
      ? prisma.agentMcpConnection.findMany({
          where: { mcpServerId: { in: serverIds }, agent: { slug: scope.agentSlug, orgId: agentOrgId } },
          select: { mcpServerId: true },
        })
      : Promise.resolve([] as Array<{ mcpServerId: string }>),
  ]);

  return {
    personal: new Set(personal.map((c) => c.mcpServerId)),
    org: new Set([...on, ...shared.filter((s) => orgCredentialsFallBack(s.type, s.isOauth))].map((s) => s.id)),
    agent: new Set(agentConns.map((c) => c.mcpServerId)),
  };
}

export async function availableServerTypes(
  userId: string,
  serverTypes: string[],
  scope: AgentScope = {},
): Promise<Set<string>> {
  if (serverTypes.length === 0) return new Set();

  const userOrg = async () => (await prisma.user.findUnique({ where: { id: userId }, select: { orgId: true } }))?.orgId ?? null;
  const credOrgId = scope.agentOrgId ?? (await userOrg());
  const agentOrgId = scope.agentSlug ? credOrgId : null;

  const [on, personal, shared, agentConns] = await Promise.all([
    alwaysOn(credOrgId, { type: { in: serverTypes } }),
    prisma.userMcpConnection.findMany({
      where: { userId, mcpServer: { type: { in: serverTypes } } },
      select: { mcpServer: { select: { type: true } } },
    }),
    credOrgId
      ? prisma.mcpServer.findMany({
          where: { type: { in: serverTypes }, globalCredentials: { some: { orgId: credOrgId } } },
          select: { type: true, isOauth: true },
        })
      : Promise.resolve([] as Array<{ type: string; isOauth: boolean }>),
    scope.agentSlug && agentOrgId
      ? prisma.agentMcpConnection.findMany({
          where: { mcpServer: { type: { in: serverTypes } }, agent: { slug: scope.agentSlug, orgId: agentOrgId } },
          select: { mcpServer: { select: { type: true } } },
        })
      : Promise.resolve([] as Array<{ mcpServer: { type: string } }>),
  ]);

  return new Set([
    ...serverTypes.filter((type) => SPACES_SERVERS.has(type)),
    ...on.map((s) => s.type),
    ...personal.map((c) => c.mcpServer.type),
    ...shared.filter((s) => orgCredentialsFallBack(s.type, s.isOauth)).map((s) => s.type),
    ...agentConns.map((c) => c.mcpServer.type),
  ].filter((type) => !isOffInOrg(type, credOrgId)));
}

export async function availableServerTypesSafe(
  userId: string,
  serverTypes: string[],
  scope: AgentScope = {},
): Promise<Set<string> | null> {
  try {
    return await availableServerTypes(userId, serverTypes, scope);
  } catch (err) {
    log.warn(
      `availability lookup failed for user ${userId}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}
