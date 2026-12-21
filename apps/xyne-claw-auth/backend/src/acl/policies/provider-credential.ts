/**
 * Org-shared provider credentials (SharedProviderCredential) and the agents an admin binds to
 * them, by id, in the principal's own org only. Who may act (an agent admin) is the route's check.
 *
 *   shared     a shared credential of the person's org (the agents bound to one are named by
 *              acl/policies/agent.ts orgAgent)
 */
import { prisma } from "../../db.js";
import { isPersonInOrg, type Principal } from "../principal.js";

export async function shared(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  return !!(await prisma.sharedProviderCredential.findFirst({ where: { id, orgId: p.orgId }, select: { id: true } }));
}
