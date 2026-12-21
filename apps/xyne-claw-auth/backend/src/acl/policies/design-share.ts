/**
 * Design Studio share links (DesignArtifactShare), by id in the principal's own org.
 *
 *   own   an active share the person owns
 */
import { prisma } from "../../db.js";
import { isPersonInOrg, type Principal } from "../principal.js";

export async function own(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  return !!(await prisma.designArtifactShare.findFirst({ where: { id, ownerUserId: { in: [...p.ids] }, orgId: p.orgId }, select: { id: true } }));
}
