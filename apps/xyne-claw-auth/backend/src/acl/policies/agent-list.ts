/**
 * Agent lists and agents named by id: the same visibility as acl/policies/agent.ts `see`, as a
 * query, for views that list or count many agents (metrics, the agent index, pickers).
 *
 *   visibleWhere   the agents of the person's org they may see: org-global, owned or shared with
 *                  them, or (for a run) its own agent; every agent of the org for an agent admin
 *   seeById        an agent named by id, in the person's org, that they may see
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../db.js";
import { isPerson, type Principal } from "../principal.js";
import { see } from "./agent.js";
import { agentAdmin } from "./org.js";

/** Null when the principal has no person or no org: it sees no agent. */
export async function visibleWhere(p: Principal): Promise<Prisma.AgentWhereInput | null> {
  if (!isPerson(p) || !p.orgId) return null;
  if (await agentAdmin(p)) return { orgId: p.orgId };
  const ids = [...p.ids];
  const own = p.kind === "run" && p.agentSlug ? [{ slug: p.agentSlug }] : [];
  return { orgId: p.orgId, OR: [{ scope: "global" }, { ownerUserId: { in: ids } }, { shares: { some: { userId: { in: ids } } } }, ...own] };
}

/** The slugs of the agents `p` may see. */
export async function visibleSlugs(p: Principal): Promise<Set<string>> {
  const where = await visibleWhere(p);
  if (!where) return new Set();
  return new Set((await prisma.agent.findMany({ where, select: { slug: true } })).map((a) => a.slug));
}

export async function seeById(p: Principal, agentId: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  const agent = await prisma.agent.findFirst({ where: { id: agentId, orgId: p.orgId }, select: { slug: true } });
  return !!agent && see(p, agent.slug);
}
