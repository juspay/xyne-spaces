/**
 * Agents: who may see, call, edit or administer one, by slug in the principal's own org. Every
 * route that names an agent checks one of these (acl/guard.ts), with all of the person's ids
 * (canonical, Spaces, workspace aliases), not one.
 *
 *   see      it's org-global, the person owns it or it's shared with them, they're an agent
 *            admin of the org, or the principal is a run of it (an agent-owned run, whose person
 *            is "agent", so sees the org's global agents and itself)
 *   invoke   see, and the agent's privacy whitelist admits them
 *   edit     the owner, an EDITOR or CONTRIBUTOR share, or an agent admin of the org
 *   ownRun   a run acting for this same agent
 */
import { isAgentInvocableBy } from "xyne-claw-shared";
import { prisma } from "../../db.js";
import { isAgentAdmin } from "../../middleware/agent-acl.js";
import { isPerson, type Principal } from "../principal.js";

async function visibleAgent(p: Principal, slug: string) {
  if (!isPerson(p) || !p.orgId) return null;
  const ids = [...p.ids];
  return prisma.agent.findFirst({
    where: { orgId: p.orgId, slug, OR: [{ scope: "global" }, { ownerUserId: { in: ids } }, { shares: { some: { userId: { in: ids } } } }] },
    select: { id: true, config: true, ownerUserId: true },
  });
}

async function agentAdmin(p: Principal): Promise<boolean> {
  return isPerson(p) && !!p.orgId && isAgentAdmin(p.userId, p.orgId);
}

async function exists(p: Principal, slug: string): Promise<boolean> {
  return isPerson(p) && !!p.orgId && !!(await prisma.agent.findUnique({ where: { orgId_slug: { orgId: p.orgId, slug } }, select: { id: true } }));
}

export async function see(p: Principal, slug: string): Promise<boolean> {
  if (ownRun(p, slug)) return exists(p, slug);
  if (await visibleAgent(p, slug)) return true;
  return (await agentAdmin(p)) && exists(p, slug);
}

export async function invoke(p: Principal, slug: string): Promise<boolean> {
  if (p.kind === "run") return p.agentSlug === slug || see(p, slug);
  const agent = await visibleAgent(p, slug);
  if (!agent || !isPerson(p)) return false;
  return p.ids.some((id) => isAgentInvocableBy(agent.config as Record<string, unknown> | null, id));
}

export async function edit(p: Principal, slug: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  const ids = [...p.ids];
  const agent = await prisma.agent.findFirst({
    where: { orgId: p.orgId, slug, OR: [{ ownerUserId: { in: ids } }, { shares: { some: { userId: { in: ids }, role: { in: ["EDITOR", "CONTRIBUTOR"] } } } }] },
    select: { id: true },
  });
  if (agent) return true;
  return (await agentAdmin(p)) && exists(p, slug);
}

/** A run of this same agent (its session token names the agent). */
export function ownRun(p: Principal, slug: string): boolean {
  return p.kind === "run" && p.agentSlug === slug;
}
