/**
 * Which agents a person may see, for lists and counts (metrics, the agent index, pickers). It's the
 * rule of agent.ts `see`, as one query instead of a check per agent:
 *
 *   prisma.agent.findMany({ where: await visibleWhere(p) })   only the agents they may see
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../db.js";
import { agentVisibleToUser } from "../../repositories/agentRepository.js";
import { isPersonInOrg, type Principal } from "../principal.js";
import { see } from "./agent.js";
import { agentAdmin } from "./org.js";

/**
 * The query for the agents `p` may see: every agent of the org for an agent admin; otherwise the
 * global ones, theirs, those shared with them and, for a run, its own agent. Null means none: a caller
 * with no org (or a service) sees no agent.
 */
export async function visibleWhere(p: Principal): Promise<Prisma.AgentWhereInput | null> {
  if (!isPersonInOrg(p)) return null;
  if (await agentAdmin(p)) return { orgId: p.orgId };
  const own = p.kind === "run" && p.agentSlug ? [{ slug: p.agentSlug }] : [];
  return { orgId: p.orgId, OR: [...(agentVisibleToUser(p.ids).OR as Prisma.AgentWhereInput[]), ...own] };
}

/** The slugs of the agents `p` may see. */
export async function visibleSlugs(p: Principal): Promise<Set<string>> {
  const where = await visibleWhere(p);
  if (!where) return new Set();
  return new Set((await prisma.agent.findMany({ where, select: { slug: true } })).map((a) => a.slug));
}

/** May `p` see this agent, named by id? Finds it in the caller's org, then asks agent.ts `see`. */
export async function seeById(p: Principal, agentId: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  const agent = await prisma.agent.findFirst({ where: { id: agentId, orgId: p.orgId }, select: { slug: true } });
  return !!agent && see(p, agent.slug);
}
