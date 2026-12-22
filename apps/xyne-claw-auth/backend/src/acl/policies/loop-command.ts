/**
 * Loop commands: saved commands an org's people can reuse, by id.
 *
 *   guard({ who: ["user"], params: { id: edit } })
 *   → edit(p, "command-1")   may this person change this command?
 */
import { prisma } from "../../db.js";
import { isPerson, isPersonInOrg, type Principal } from "../principal.js";
import { agentAdmin } from "./org.js";

/** The command, if it's in the caller's org; else null. */
async function commandOf(p: Principal, id: string) {
  if (!isPersonInOrg(p)) return null;
  return prisma.loopCommandDefinition.findFirst({ where: { id, orgId: p.orgId }, select: { published: true, createdByUserId: true } });
}

/** May `p` see it? Anyone in the org once it is published; before that, its creator or an agent admin. */
export async function read(p: Principal, id: string): Promise<boolean> {
  const row = await commandOf(p, id);
  if (!row || !isPerson(p)) return false;
  return row.published || p.ids.includes(row.createdByUserId) || agentAdmin(p);
}

/** May `p` change it? Its creator or an agent admin. */
export async function edit(p: Principal, id: string): Promise<boolean> {
  const row = await commandOf(p, id);
  if (!row || !isPerson(p)) return false;
  return p.ids.includes(row.createdByUserId) || agentAdmin(p);
}
