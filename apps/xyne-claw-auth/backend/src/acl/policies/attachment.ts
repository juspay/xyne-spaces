/**
 * Files uploaded to a chat, by id.
 *
 *   guard({ who: ["user"], params: { id: attachment.own } })
 *   → own(p, "file-1")   did this person upload this file?
 *
 * A file opened through a design share or a review room is checked by that share's own rule, not here.
 */
import { prisma } from "../../db.js";
import { isPersonInOrg, type Principal } from "../principal.js";

/** Did they upload this file? Nobody else passes, admins included. */
export async function own(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  return !!(await prisma.chatAttachment.findFirst({ where: { id, uploaderUserId: { in: [...p.ids] } }, select: { id: true } }));
}
