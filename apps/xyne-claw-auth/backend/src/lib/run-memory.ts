import { bankIdForAgentOrg, isDigitalTwinAgent } from "xyne-claw-shared";

/** The run's org and its agent's memory bank (per org); the twin's bank is fixed, so the runtime picks it. */
export function runMemoryFields(agentSlug: string | undefined, orgId: string): { orgId: string; memoryBankId?: string } {
  return agentSlug && !isDigitalTwinAgent(agentSlug)
    ? { orgId, memoryBankId: bankIdForAgentOrg(agentSlug, orgId) }
    : { orgId };
}
