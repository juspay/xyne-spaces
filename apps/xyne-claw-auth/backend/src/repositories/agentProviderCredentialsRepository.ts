/**
 * Agent-scoped provider credentials — the "shared key" fallback used when a
 * user runs an agent without their own personal provider configured.
 *
 * Resolution precedence at dispatch (in webhook.ts / agent-chat.ts / run-stream.ts):
 *   1. userAgentConfig.provider + userProviderCredentials   (personal)
 *   2. agent.config.provider + THIS TABLE                   (shared)
 *   3. "spaces" / LiteLLM platform default                  (fallback)
 *
 * Writes gated by AGENT_OWNER or admin via the route handlers in
 * routes/agents.ts. The decrypted key is NEVER returned by any read endpoint
 * — only ever decrypted in-process at dispatch time.
 */

import { prisma } from "../db.js";
import { applySharedCredentialOverride } from "../lib/shared-credential-override.js";
import { agentCredentialScope, sharedCredentialScope, type CredentialFields, type CredentialScope } from "../lib/provider-credential-scope.js";
import type { AgentProviderCredentials, SharedProviderCredential } from "@prisma/client";

/** An agent cred row with shared-credential material already substituted in,
 *  and its key's vault scope (provider-credential-vault.ts). Consumers keep
 *  treating it like a plain row; `sharedCredentialId` (when set) tells
 *  OAuth-refresh code to persist rotated bundles to the SHARED row
 *  (`shared:<id>:<provider>` single-flight key), not the binding. */
export type EffectiveAgentCredRow = AgentProviderCredentials & { vaultScope: CredentialScope };

const withOwner = { sharedCredential: true, agent: { select: { orgId: true } } } as const;

/** Binding rows carry no key material of their own — substitute the shared
 *  credential's secret + defaults, keeping this row's model/baseUrl/
 *  reasoningEffort as per-agent overrides. Non-binding rows pass through. */
function materialize(
  row: AgentProviderCredentials & { sharedCredential: SharedProviderCredential | null; agent: { orgId: string } },
): EffectiveAgentCredRow {
  const { sharedCredential: shared, agent, ...rest } = row;
  if (!row.sharedCredentialId || !shared) return { ...rest, vaultScope: agentCredentialScope(agent.orgId, rest.agentId, rest.provider) };
  return {
    ...rest,
    encryptedKey: shared.encryptedKey,
    iv: shared.iv,
    authTag: shared.authTag,
    authType: shared.authType,
    model: rest.model ?? shared.model,
    baseUrl: rest.baseUrl ?? shared.baseUrl,
    reasoningEffort: rest.reasoningEffort ?? shared.reasoningEffort,
    vaultScope: sharedCredentialScope(shared),
  };
}

export const agentProviderCredentialsRepository = {
  findByAgentAndProvider: async (agentId: string, provider: string): Promise<EffectiveAgentCredRow | null> => {
    const row = await prisma.agentProviderCredentials.findUnique({
      where: { agentId_provider: { agentId, provider } },
      include: withOwner,
    });
    return row ? materialize(await applySharedCredentialOverride(row, { agentId })) : null;
  },

  listByAgent: async (agentId: string): Promise<EffectiveAgentCredRow[]> => {
    const rows = await prisma.agentProviderCredentials.findMany({
      where: { agentId },
      include: withOwner,
    });
    return (await Promise.all(rows.map((row) => applySharedCredentialOverride(row, { agentId })))).map(materialize);
  },

  /**
   * Write the row's `fields`, and `secret` (an API key or OAuth bundle) when given: sealed by
   * the vault for this agent (provider-credential-vault.ts keyColumns).
   */
  upsert: async (agentId: string, provider: string, fields: CredentialFields & { createdByUserId?: string | null }, secret?: string) => {
    const where = { agentId_provider: { agentId, provider } };
    const existing = await prisma.agentProviderCredentials.findUnique({ where });
    const { orgId } = await prisma.agent.findUniqueOrThrow({ where: { id: agentId }, select: { orgId: true } });
    const { keyColumns } = await import("../lib/provider-credential-vault.js");
    const key = await keyColumns(agentCredentialScope(orgId, agentId, provider), provider, fields, secret, existing);
    return prisma.agentProviderCredentials.upsert({
      where,
      create: { agentId, provider, ...fields, ...key },
      // Writing own key material converts a binding back into a dedicated
      // credential — otherwise the stale sharedCredentialId would keep
      // shadowing the newly connected key at materialize time.
      update: secret !== undefined ? { ...fields, ...key, sharedCredentialId: null } : { ...fields, ...key },
    });
  },

  /** Bind an agent to a shared credential (key fields stay null; model/
   *  reasoningEffort act as per-agent overrides). */
  bindShared: (agentId: string, provider: string, sharedCredentialId: string, overrides?: { model?: string | null; reasoningEffort?: string | null }) =>
    prisma.agentProviderCredentials.upsert({
      where: { agentId_provider: { agentId, provider } },
      create: {
        agentId,
        provider,
        sharedCredentialId,
        encryptedKey: null,
        iv: null,
        authTag: null,
        model: overrides?.model ?? null,
        reasoningEffort: overrides?.reasoningEffort ?? null,
      },
      update: {
        sharedCredentialId,
        encryptedKey: null,
        iv: null,
        authTag: null,
        ...(overrides ? { model: overrides.model ?? null, reasoningEffort: overrides.reasoningEffort ?? null } : {}),
      },
    }),

  delete: (agentId: string, provider: string) =>
    prisma.agentProviderCredentials.delete({
      where: { agentId_provider: { agentId, provider } },
    }),
};
