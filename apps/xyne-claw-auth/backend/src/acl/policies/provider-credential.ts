/**
 * Model provider credentials an org shares between its agents, by id.
 *
 *   guard({ who: ["user"], params: { id: credential.shared }, check: org.agentAdmin })
 *   → shared(p, "credential-1")   is this credential of the person's org?
 */
import { prisma } from "../../db.js";
import { isPersonInOrg, type Principal } from "../principal.js";

/**
 * Is this credential the caller's org's? Anyone in the org passes, so the route must also check
 * org.agentAdmin.
 */
export async function shared(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  return !!(await prisma.sharedProviderCredential.findFirst({ where: { id, orgId: p.orgId }, select: { id: true } }));
}
