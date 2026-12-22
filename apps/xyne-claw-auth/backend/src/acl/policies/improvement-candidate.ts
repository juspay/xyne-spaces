/**
 * Suggested improvements to an agent, by id.
 *
 *   guard({ who: ["user"], params: { id: candidateAcl.edit } })
 *   → edit(p, "candidate-1")   may this person apply this suggestion?
 */
import { prisma } from "../../db.js";
import { isPersonInOrg, type Principal } from "../principal.js";
import { edit as editAgent } from "./agent.js";

/** May `p` act on this suggestion? Whoever may edit the agent it is for (agent.ts `edit`). */
export async function edit(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  const candidate = await prisma.agentImprovementCandidate.findFirst({ where: { id, orgId: p.orgId }, select: { agentSlug: true } });
  return !!candidate && editAgent(p, candidate.agentSlug);
}
