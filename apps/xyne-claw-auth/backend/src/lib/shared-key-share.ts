/** Adding agents to a model key that is shared already (POST .../provider-credentials/:provider/share). */
import { prisma } from "../db.js";
import { listTarget } from "./admin-passkey.js";
import { isSelf, type Principal } from "../acl/principal.js";

/** Whether one of these agents of the org is another person's: then an admin is sharing, not an owner. */
export async function sharesWithOthers(p: Principal | undefined, orgId: string, agentIds: string[]): Promise<boolean> {
  const agents = await prisma.agent.findMany({ where: { id: { in: agentIds }, orgId }, select: { ownerUserId: true } });
  return agents.some((a) => !isSelf(p, a.ownerUserId));
}

/** What the admin approves: whose key, and the agents. */
export const shareTarget = (key: string, agentIds: string[]): string => `${key} ${listTarget(agentIds)}`;
