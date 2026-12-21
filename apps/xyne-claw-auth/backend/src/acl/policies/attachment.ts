/**
 * Chat attachments: a person reaches only the files they uploaded. Shared views of someone else's file (a
 * design share, a review room) open it with their own policy, not this one.
 *
 *   own   the acting person uploaded it
 */
import { prisma } from "../../db.js";
import { isPerson, type Principal } from "../principal.js";

export async function own(p: Principal, id: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  return !!(await prisma.chatAttachment.findFirst({ where: { id, uploaderUserId: { in: [...p.ids] } }, select: { id: true } }));
}
