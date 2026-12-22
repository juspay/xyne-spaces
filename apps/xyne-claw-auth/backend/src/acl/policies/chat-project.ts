/**
 * Chat projects: the folders a person sorts their own chats into, by id.
 *
 *   guard({ who: ["user"], params: { projectId: chatProject.own } })
 *   → own(p, "project-1")   is this their folder?
 */
import { prisma } from "../../db.js";
import { isPersonInOrg, type Principal } from "../principal.js";

/** Is this their own project, in their org? Nobody else passes. */
export async function own(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  return !!(await prisma.chatProject.findFirst({ where: { id, orgId: p.orgId, ownerUserId: { in: [...p.ids] } }, select: { id: true } }));
}
