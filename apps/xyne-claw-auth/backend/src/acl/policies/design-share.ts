/**
 * Links that share a Design Studio artifact, by id.
 *
 *   guard({ who: ["user"], params: { shareId: designShare.own } })
 *   → own(p, "share-1")   did this person make this link?
 */
import { prisma } from "../../db.js";
import { isPersonInOrg, type Principal } from "../principal.js";

/** Is this their own share link, in their org? This is for managing the link, not for opening it. */
export async function own(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  return !!(await prisma.designArtifactShare.findFirst({ where: { id, ownerUserId: { in: [...p.ids] }, orgId: p.orgId }, select: { id: true } }));
}
