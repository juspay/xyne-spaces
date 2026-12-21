/**
 * Org-shared provider credentials (SharedProviderCredential) and the agents an admin binds to
 * them, by id, in the principal's own org only. Who may act (an agent admin) is the route's check.
 *
 *   shared     a shared credential of the person's org
 *   orgAgent   an agent of the person's org, by its id (body ids on the admin routes)
 */
import { prisma } from "../../db.js";
import { isPerson, type Principal } from "../principal.js";

export async function shared(p: Principal, id: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  return !!(await prisma.sharedProviderCredential.findFirst({ where: { id, orgId: p.orgId }, select: { id: true } }));
}

export async function orgAgent(p: Principal, agentId: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  return !!(await prisma.agent.findFirst({ where: { id: agentId, orgId: p.orgId }, select: { id: true } }));
}
