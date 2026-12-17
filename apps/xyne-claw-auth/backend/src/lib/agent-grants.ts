/**
 * Grants of someone else's connection to an agent (xyne-claw-encryption plane/grants.rs), as
 * claw-auth proposes them from its own tables. A tool call uses the run's person's own connection
 * or the agent's own freely; anyone else's only once an org admin granted it to that agent on that
 * server, with their passkey. claw-auth proposes; the data plane checks the admin and the passkey.
 *
 *   proposed   what each agent can use today that is someone else's: an agent it calls
 *              (`agent:<id>`, its connection), an org subagent's (`subagent:<id>`), the org's
 *              (`global`, the org's own row; never for a connector
 *              that uses each person's own login).
 *   requests   what an org admin has still to grant (`grantRequests`): proposed, not yet granted.
 */
import { z } from "zod";
import { prisma } from "../db.js";
import { deviceCall } from "./data-plane.js";
import { orgCredentialsFallBack } from "./connector-availability.js";

/** Someone else's connection on a server, for an agent. */
export type AgentGrant = { server: string; credential: string };

const GrantList = z.object({ grants: z.array(z.object({ agent: z.string(), server: z.string(), credential: z.string() })) });

/** The agents `config` may call (`tools.callableAgents`), by slug. */
function calleeSlugs(config: unknown): string[] {
  const listed = (config as { tools?: { callableAgents?: unknown } } | null)?.tools?.callableAgents;
  return Array.isArray(listed) ? listed.filter((s): s is string => typeof s === "string") : [];
}

/** For each of `agents` (in `orgId`), by id: the grants it needs to work as it can today. */
export async function proposedGrants(orgId: string, agents: ReadonlyArray<{ id: string; config: unknown }>): Promise<Map<string, AgentGrant[]>> {
  const slugs = [...new Set(agents.flatMap((a) => calleeSlugs(a.config)))];
  const [callees, subagents, globals] = await Promise.all([
    slugs.length === 0 ? [] : prisma.agent.findMany({ where: { orgId, slug: { in: slugs } }, select: { id: true, slug: true } }),
    prisma.subagentMcpConnection.findMany({ where: { subagent: { orgId } }, select: { subagentDefinitionId: true, mcpServer: { select: { type: true } } } }),
    prisma.globalMcpCredentials.findMany({ where: { orgId }, select: { mcpServer: { select: { type: true, isOauth: true } } } }),
  ]);
  const calleeConnections =
    callees.length === 0 ? [] : await prisma.agentMcpConnection.findMany({ where: { agentId: { in: callees.map((c) => c.id) } }, select: { agentId: true, mcpServer: { select: { type: true } } } });
  const orgWide = [
    ...globals.filter((g) => orgCredentialsFallBack(g.mcpServer.type, g.mcpServer.isOauth)).map((g) => ({ server: g.mcpServer.type, credential: "global" })),
    ...subagents.map((s) => ({ server: s.mcpServer.type, credential: `subagent:${s.subagentDefinitionId}` })),
  ];
  const key = (g: AgentGrant) => `${g.server} ${g.credential}`;
  return new Map(
    agents.map((agent) => {
      const calls = new Set(callees.filter((c) => c.id !== agent.id && calleeSlugs(agent.config).includes(c.slug)).map((c) => c.id));
      const mine = calleeConnections.filter((c) => calls.has(c.agentId)).map((c) => ({ server: c.mcpServer.type, credential: `agent:${c.agentId}` }));
      const all = [...new Map([...orgWide, ...mine].map((g) => [key(g), g])).values()].sort((a, b) => key(a).localeCompare(key(b)));
      return [agent.id, all];
    }),
  );
}

export type GrantRequest = { agentId: string; slug: string; name: string; grants: AgentGrant[] };

/**
 * The grants an org admin has still to give in their org: each agent's proposed grants it doesn't
 * have yet. `names`: the org's agents' names by id, for `agent:<id>` grants.
 */
export async function grantRequests(admin: { orgId: string; userId: string }): Promise<{ requests: GrantRequest[]; names: Record<string, string> }> {
  const agents = await prisma.agent.findMany({ where: { orgId: admin.orgId }, select: { id: true, slug: true, name: true, config: true }, orderBy: { name: "asc" } });
  const [proposed, { grants }] = await Promise.all([proposedGrants(admin.orgId, agents), deviceCall("agent-grants", admin, {}).then((r) => GrantList.parse(r))]);
  const has = new Set(grants.map((g) => `${g.agent} ${g.server} ${g.credential}`));
  const requests = agents
    .map((a) => ({ agentId: a.id, slug: a.slug, name: a.name, grants: (proposed.get(a.id) ?? []).filter((g) => !has.has(`${a.id} ${g.server} ${g.credential}`)) }))
    .filter((r) => r.grants.length > 0);
  return { requests, names: Object.fromEntries(agents.map((a) => [a.id, a.name])) };
}
