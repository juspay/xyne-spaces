/**
 * Loop commands (LoopCommandDefinition), by id in the person's own org.
 *
 *   read   published in the org, the person created it, or an agent admin of the org
 *   edit   the person created it, or an agent admin of the org
 */
import { prisma } from "../../db.js";
import { isPerson, isPersonInOrg, type Principal } from "../principal.js";
import { agentAdmin } from "./org.js";

async function commandOf(p: Principal, id: string) {
  if (!isPersonInOrg(p)) return null;
  return prisma.loopCommandDefinition.findFirst({ where: { id, orgId: p.orgId }, select: { published: true, createdByUserId: true } });
}

export async function read(p: Principal, id: string): Promise<boolean> {
  const row = await commandOf(p, id);
  if (!row || !isPerson(p)) return false;
  return row.published || p.ids.includes(row.createdByUserId) || agentAdmin(p);
}

export async function edit(p: Principal, id: string): Promise<boolean> {
  const row = await commandOf(p, id);
  if (!row || !isPerson(p)) return false;
  return p.ids.includes(row.createdByUserId) || agentAdmin(p);
}
