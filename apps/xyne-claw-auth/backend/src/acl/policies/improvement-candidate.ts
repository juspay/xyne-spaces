/**
 * Agent improvement candidates (AgentImprovementCandidate), by id in the principal's own org.
 *
 *   edit   a candidate on an agent the person may edit (acl/policies/agent.ts edit)
 */
import { prisma } from "../../db.js";
import { isPersonInOrg, type Principal } from "../principal.js";
import { edit as editAgent } from "./agent.js";

export async function edit(p: Principal, id: string): Promise<boolean> {
  if (!isPersonInOrg(p)) return false;
  const candidate = await prisma.agentImprovementCandidate.findFirst({ where: { id, orgId: p.orgId }, select: { agentSlug: true } });
  return !!candidate && editAgent(p, candidate.agentSlug);
}
