/**
 * Chat projects: folders a person files their own chats into. Only the owner reaches one.
 *
 *   own   the acting person owns the project, in their org
 */
import { prisma } from "../../db.js";
import { isPerson, type Principal } from "../principal.js";

export async function own(p: Principal, id: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  // Found only when it's this person's (the ChatProject scope).
  return !!(await prisma.chatProject.findUnique({ where: { id }, select: { id: true } }));
}
