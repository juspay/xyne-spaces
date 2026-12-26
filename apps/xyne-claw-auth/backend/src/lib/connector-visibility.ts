/**
 * Who can see and use a connector (an McpServer row).
 *
 *   built-in  a type with a code adapter (mcp/static-adapters.ts): every org's, defined by code.
 *   custom    a CustomConnector row: one org's only. Seen by that org's members; used only once an
 *             admin of that org approved it (`status` "approved"). A null or empty org never matches.
 *
 * Whether a connector is built-in is decided by the code adapter, never by a missing row or org.
 * Lives here rather than in routes/servers.ts so every surface (the Slack/webhook picker, the
 * app-connectors bridge, runs) applies the same rule.
 */
import { currentPrincipal, isPerson } from "../acl/principal.js";
import { prisma } from "../db.js";
import { STATIC_ADAPTERS } from "../mcp/static-adapters.js";
import { isAgentRunUser } from "./agent-owned-run.js";

export type CustomStatus = "pending" | "approved" | "rejected";

/** What these rules read from a row: select it with `connectorAccessSelect`. */
export type ConnectorAccessRow = {
  type: string;
  enabled: boolean;
  custom: { orgId: string; status: string } | null;
};

export const connectorAccessSelect = {
  type: true,
  enabled: true,
  custom: { select: { orgId: true, status: true } },
} as const;

export function isBuiltInConnector(type: string): boolean {
  return Object.hasOwn(STATIC_ADAPTERS, type);
}

/** A custom connector of `orgId` (both set and equal). */
function inOrg(row: ConnectorAccessRow, orgId: string | null | undefined): boolean {
  return !!row.custom && !!row.custom.orgId && !!orgId && row.custom.orgId === orgId;
}

/** Listed to members of `orgId`: every built-in; a custom connector of that org, in any status. */
export function isVisibleInOrg(row: ConnectorAccessRow, orgId: string | null | undefined): boolean {
  return isBuiltInConnector(row.type) || inOrg(row, orgId);
}

/** Usable in `orgId`: switched on, and a built-in or that org's approved custom connector. */
export function isUsableInOrg(row: ConnectorAccessRow, orgId: string | null | undefined): boolean {
  if (!row.enabled) return false;
  return isBuiltInConnector(row.type) || (inOrg(row, orgId) && row.custom!.status === "approved");
}

/**
 * The org a connection's session acts in, for the rules above: a user's own org (User.orgId), or,
 * for the session keys an agent's or subagent's own connection is checked under
 * (`agent:<id>:<instance>`, `subagent:<id>:<instance>`), that agent's or subagent's org. A run the
 * agent itself owns has no user row: its org is the one its principal acts in.
 */
export async function userOrgId(userId: string): Promise<string | null> {
  if (!userId) return null;
  if (isAgentRunUser(userId)) {
    const acting = currentPrincipal();
    return isPerson(acting) && isAgentRunUser(acting.userId) ? acting.orgId ?? null : null;
  }
  const [kind, id] = userId.split(":");
  if (kind === "agent" && id) {
    return (await prisma.agent.findUnique({ where: { id }, select: { orgId: true } }))?.orgId ?? null;
  }
  if (kind === "subagent" && id) {
    return (await prisma.subagentDefinition.findUnique({ where: { id }, select: { orgId: true } }))?.orgId ?? null;
  }
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { orgId: true } });
  return user?.orgId ?? null;
}

/** Sources (`mcp:<type>`) of the connector tools `orgId` can see: the built-ins' and its own custom connectors'. */
async function visibleConnectorSources(orgId: string | null): Promise<string[]> {
  const custom = orgId ? await prisma.mcpServer.findMany({ where: { custom: { orgId } }, select: { type: true } }) : [];
  return [...Object.keys(STATIC_ADAPTERS), ...custom.map((server) => server.type)].map((type) => `mcp:${type}`);
}

/** A new custom connector starts without tools: any row left from an earlier one of its type goes. */
export async function clearConnectorTools(type: string): Promise<void> {
  await prisma.tool.deleteMany({ where: { source: `mcp:${type}` } });
}

/** Whether `orgId` can see a tool, by the tool's source. A tool that is no connector's is every org's. */
export async function toolVisibility(orgId: string | null): Promise<(source: string) => boolean> {
  const visible = new Set(await visibleConnectorSources(orgId));
  return (source) => !source.startsWith("mcp:") || visible.has(source);
}

/** The tool rows `orgId` can see, as a Prisma filter (the rule of toolVisibility). */
export async function visibleToolsWhere(orgId: string | null) {
  return { AND: [{ OR: [{ NOT: { source: { startsWith: "mcp:" } } }, { source: { in: await visibleConnectorSources(orgId) } }] }] };
}
