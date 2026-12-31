/**
 * Grants of someone else's connection to an agent (xyne-claw-encryption plane/grants.rs), as
 * claw-auth proposes them from its own tables. A tool call uses the run's person's own connection
 * or the agent's own freely; anyone else's only once an org admin granted it to that agent on that
 * server, with their passkey. claw-auth proposes; the data plane checks the admin and the passkey.
 *
 *   proposed   what each agent can use today that is someone else's: an agent it calls
 *              (`agent:<id>`, its connection), an org subagent's (`subagent:<id>`).
 *   shared     the org's own logins (`global`; never for a connector that uses each person's own
 *              login), granted once for every agent (EVERY_AGENT) or to chosen ones.
 *   requests   what an org admin has still to grant (`grantRequests`): proposed, not yet granted.
 */
import { z } from "zod";
import { prisma } from "../db.js";
import { deviceCall } from "./data-plane.js";
import { orgCredentialsFallBack } from "./connector-availability.js";

/** The agent of a grant to every agent of the org; only a `global` one has it. */
export const EVERY_AGENT = "*";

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
  const [callees, subagents] = await Promise.all([
    slugs.length === 0 ? [] : prisma.agent.findMany({ where: { orgId, slug: { in: slugs } }, select: { id: true, slug: true } }),
    prisma.subagentMcpConnection.findMany({ where: { subagent: { orgId } }, select: { subagentDefinitionId: true, mcpServer: { select: { type: true } } } }),
  ]);
  const calleeConnections =
    callees.length === 0 ? [] : await prisma.agentMcpConnection.findMany({ where: { agentId: { in: callees.map((c) => c.id) } }, select: { agentId: true, mcpServer: { select: { type: true } } } });
  const orgWide = subagents.map((s) => ({ server: s.mcpServer.type, credential: `subagent:${s.subagentDefinitionId}` }));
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

/** The org's own login for `server`: granted to every agent, or to `agents` (ids). `saved`: there is one now. */
export type SharedLogin = { server: string; saved: boolean; everyAgent: boolean; agents: string[] };

/**
 * The org's own logins, and any still granted whose login is gone: the grant would hold for the next
 * one saved, so an admin can remove it. A deleted agent's grants are left out.
 */
async function sharedLogins(orgId: string, agentIds: ReadonlySet<string>, grants: ReadonlyArray<AgentGrant & { agent: string }>): Promise<SharedLogin[]> {
  const rows = await prisma.globalMcpCredentials.findMany({ where: { orgId }, select: { mcpServer: { select: { type: true, isOauth: true } } } });
  const saved = new Set(rows.filter((r) => orgCredentialsFallBack(r.mcpServer.type, r.mcpServer.isOauth)).map((r) => r.mcpServer.type));
  const given = grants.filter((g) => g.credential === "global" && (g.agent === EVERY_AGENT || agentIds.has(g.agent)));
  return [...new Set([...saved, ...given.map((g) => g.server)])].sort().map((server) => {
    const agents = given.filter((g) => g.server === server).map((g) => g.agent);
    return { server, saved: saved.has(server), everyAgent: agents.includes(EVERY_AGENT), agents: agents.filter((a) => a !== EVERY_AGENT) };
  });
}

/** `owner`, `createdAt`: whose agent it is and since when, for the admin to tell agents apart. */
export type GrantRequest = { agentId: string; slug: string; name: string; owner: string | null; createdAt: string; grants: AgentGrant[] };

const person = (u: { name: string; email: string }) => `${u.name} (${u.email})`;

/** The org's subagents among `grants`, by id: "name, made by whom". */
async function subagentNames(orgId: string, grants: readonly AgentGrant[]): Promise<Record<string, string>> {
  const ids = [...new Set(grants.filter((g) => g.credential.startsWith("subagent:")).map((g) => g.credential.slice("subagent:".length)))];
  if (ids.length === 0) return {};
  const rows = await prisma.subagentDefinition.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, name: true, createdByUserId: true } });
  const makers = await prisma.user.findMany({ where: { id: { in: rows.flatMap((r) => r.createdByUserId ?? []) } }, select: { id: true, name: true, email: true } });
  return Object.fromEntries(
    rows.map((r) => {
      const maker = makers.find((u) => u.id === r.createdByUserId);
      return [r.id, maker ? `${r.name}, made by ${person(maker)}` : r.name];
    }),
  );
}

/**
 * The grants an org admin has still to give in their org: each agent's proposed grants it doesn't
 * have yet; and the org's own logins with who may use them. `names`: the org's agents by id,
 * each with its slug, as two may have one name. `subagents`: those asked about, by id, with who made them.
 */
export async function grantRequests(admin: { orgId: string; userId: string }): Promise<{ requests: GrantRequest[]; shared: SharedLogin[]; names: Record<string, string>; subagents: Record<string, string> }> {
  const agents = await prisma.agent.findMany({ where: { orgId: admin.orgId }, select: { id: true, slug: true, name: true, config: true, createdAt: true, owner: { select: { name: true, email: true } } }, orderBy: { name: "asc" } });
  const [proposed, { grants }] = await Promise.all([proposedGrants(admin.orgId, agents), deviceCall("agent-grants", admin, {}).then((r) => GrantList.parse(r))]);
  const has = new Set(grants.map((g) => `${g.agent} ${g.server} ${g.credential}`));
  const requests = agents
    .map((a) => ({ agentId: a.id, slug: a.slug, name: a.name, owner: a.owner ? person(a.owner) : null, createdAt: a.createdAt.toISOString(), grants: (proposed.get(a.id) ?? []).filter((g) => !has.has(`${a.id} ${g.server} ${g.credential}`)) }))
    .filter((r) => r.grants.length > 0);
  const names = Object.fromEntries(agents.map((a) => [a.id, `${a.name} (@${a.slug})`]));
  const subagents = await subagentNames(admin.orgId, requests.flatMap((r) => r.grants));
  return { requests, shared: await sharedLogins(admin.orgId, new Set(agents.map((a) => a.id)), grants), names, subagents };
}
