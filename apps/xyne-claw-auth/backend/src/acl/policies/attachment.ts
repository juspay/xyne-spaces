/**
 * Chat attachments: a person reaches only the files they uploaded, in their org (the
 * ChatAttachment scope, acl/models/conversation.ts). Shared views of someone else's file (a
 * design share, a review room) open it with their own policy, not this one.
 *
 *   own   the acting person uploaded it
 */
import { prisma } from "../../db.js";
import { isPerson, type Principal } from "../principal.js";

export async function own(p: Principal, id: string): Promise<boolean> {
  if (!isPerson(p) || !p.orgId) return false;
  // Found only when it's this person's (the ChatAttachment scope).
  return !!(await prisma.chatAttachment.findUnique({ where: { id }, select: { id: true } }));
}
