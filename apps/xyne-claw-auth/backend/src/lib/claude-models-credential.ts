import { agentRepository, agentProviderCredentialsRepository, userProviderCredentialsRepository } from "../repositories/index.js";
import type { StoredModelSource } from "./provider-credential-verify.js";

/**
 * Which stored Claude credential lists the models for this user and agent: the user's own,
 * else the agent's. Never opened here; the data plane lists them (provider-credential-verify.ts).
 */
export async function resolveClaudeModelsCredential(input: { userId: string; agentSlug: string; orgId: string | undefined }): Promise<StoredModelSource | null> {
  const userCred = await userProviderCredentialsRepository.findByUserAndProvider(input.userId, "claude");
  if (userCred?.encryptedKey) return { vaultScope: userCred.vaultScope, baseUrl: userCred.baseUrl, authType: userCred.authType };
  const agentRow = await agentRepository.findBySlug(input.agentSlug, input.orgId);
  const agentCred = agentRow ? await agentProviderCredentialsRepository.findByAgentAndProvider(agentRow.id, "claude") : null;
  if (agentCred?.encryptedKey) return { vaultScope: agentCred.vaultScope, baseUrl: agentCred.baseUrl, authType: agentCred.authType };
  return null;
}
