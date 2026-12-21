/**
 * Chat projects: folders a person files their own chats into. Only the owner reaches one.
 *
 *   own   the acting person owns the project, in their org
 */
import { prisma } from "../../db.js";
import { isPerson, type Principal } from "../principal.js";

export async function own(p: Principal, id: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  return !!(await prisma.chatProject.findFirst({ where: { id, orgId: p.orgId, ownerUserId: { in: [...p.ids] } }, select: { id: true } }));
}
