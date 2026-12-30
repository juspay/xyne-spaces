import { prisma } from "../db.js";
import { applySharedCredentialOverride } from "../lib/shared-credential-override.js";
import { sharedCredentialScope, userCredentialScope, type CredentialFields, type CredentialScope } from "../lib/provider-credential-scope.js";
import type { UserProviderCredentials, SharedProviderCredential } from "@prisma/client";
import type { SealedCredential } from "../lib/data-plane.js";

/** A user's credential row as used: its key's vault scope attached (provider-credential-scope.ts), and the name of the shared key it uses, if any. */
export type EffectiveUserCredRow = UserProviderCredentials & { vaultScope: CredentialScope; sharedCredentialName?: string };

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
    facts: shared.facts,
    model: rest.model ?? shared.model,
    baseUrl: rest.baseUrl ?? shared.baseUrl,
    reasoningEffort: rest.reasoningEffort ?? shared.reasoningEffort,
    vaultScope: sharedCredentialScope(shared),
    sharedCredentialName: shared.name,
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
   * Write the row's `fields`, and the key when `sealed` is given: what the data plane sealed for
   * this user (credentials/obtain, grant, copy) and the facts it read. claw-auth never holds the
   * key. Writing a key converts a binding back into a dedicated credential.
   */
  upsert: async (userId: string, provider: string, fields: CredentialFields, sealed?: SealedCredential) => {
    const where = { userId_provider: { userId, provider } };
    const key = sealed ? { encryptedKey: sealed.ciphertext, iv: null, authTag: null, facts: sealed.facts } : {};
    return prisma.userProviderCredentials.upsert({
      where,
      create: { userId, provider, ...fields, ...key },
      update: sealed ? { ...fields, ...key, sharedCredentialId: null } : { ...fields },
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
