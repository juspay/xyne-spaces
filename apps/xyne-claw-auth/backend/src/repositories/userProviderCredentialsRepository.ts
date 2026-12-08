import { prisma } from "../db.js";
import { applySharedCredentialOverride } from "../lib/shared-credential-override.js";
import { sharedCredentialScope, userCredentialScope, type CredentialFields, type CredentialScope } from "../lib/provider-credential-scope.js";
import type { UserProviderCredentials, SharedProviderCredential } from "@prisma/client";

/** A user's credential row as used: its key's vault scope attached (provider-credential-vault.ts). */
export type EffectiveUserCredRow = UserProviderCredentials & { vaultScope: CredentialScope };

const withOwner = { sharedCredential: true, user: { select: { orgId: true } } } as const;

/** Binding rows (sharedCredentialId set) carry no key material — substitute
 *  the shared credential's secret + defaults, keeping this row's model/
 *  baseUrl/reasoningEffort as personal overrides. Mirrors the agent-side
 *  materializer in agentProviderCredentialsRepository. */
function materialize(
  row: UserProviderCredentials & { sharedCredential: SharedProviderCredential | null; user: { orgId: string } },
): EffectiveUserCredRow {
  const { sharedCredential: shared, user, ...rest } = row;
  if (!row.sharedCredentialId || !shared) return { ...rest, vaultScope: userCredentialScope(user.orgId, rest.userId, rest.provider) };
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

export const userProviderCredentialsRepository = {
  findByUserAndProvider: async (userId: string, provider: string): Promise<EffectiveUserCredRow | null> => {
    const row = await prisma.userProviderCredentials.findUnique({
      where: { userId_provider: { userId, provider } },
      include: withOwner,
    });
    return row ? materialize(await applySharedCredentialOverride(row, { userId })) : null;
  },

  listByUser: async (userId: string): Promise<EffectiveUserCredRow[]> => {
    const rows = await prisma.userProviderCredentials.findMany({
      where: { userId },
      include: withOwner,
    });
    return (await Promise.all(rows.map((row) => applySharedCredentialOverride(row, { userId })))).map(materialize);
  },

  /**
   * Write the row's `fields`, and `secret` (an API key or OAuth bundle) when given: sealed by
   * the vault for this user (provider-credential-vault.ts keyColumns).
   */
  upsert: async (userId: string, provider: string, fields: CredentialFields, secret?: string) => {
    const where = { userId_provider: { userId, provider } };
    const existing = await prisma.userProviderCredentials.findUnique({ where });
    const { orgId } = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { orgId: true } });
    const { keyColumns } = await import("../lib/provider-credential-vault.js");
    const key = await keyColumns(userCredentialScope(orgId, userId, provider), provider, fields, secret, existing);
    return prisma.userProviderCredentials.upsert({
      where,
      create: { userId, provider, ...fields, ...key },
      // Writing own key material converts a binding back into a dedicated
      // credential (same rule as the agent-side repository).
      update: secret !== undefined ? { ...fields, ...key, sharedCredentialId: null } : { ...fields, ...key },
    });
  },
  /** Bind the user's provider slot to a shared credential. */
  bindShared: (userId: string, provider: string, sharedCredentialId: string, overrides?: { model?: string | null; reasoningEffort?: string | null }) =>
    prisma.userProviderCredentials.upsert({
      where: { userId_provider: { userId, provider } },
      create: {
        userId,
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

  delete: (userId: string, provider: string) =>
    prisma.userProviderCredentials.delete({ where: { userId_provider: { userId, provider } } }),
};
