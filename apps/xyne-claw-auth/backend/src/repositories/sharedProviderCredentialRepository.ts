/**
 * Org-level shared provider credentials ("Team Codex" etc.) — stored ONCE and
 * bound to selected agents via AgentProviderCredentials.sharedCredentialId.
 *
 * Why: per-agent copies of one ChatGPT-account OAuth bundle invalidate each
 * other (every re-auth/refresh of one copy revokes the others' sessions —
 * the 2026-07-14 "codex not working" incident). A shared row means exactly
 * one live provider session per credential; the data plane's OAuth refresh persists back HERE.
 *
 * Admin-managed (routes/admin.ts). The key is sealed by the data plane (through the vault) for
 * the row's org and owner; claw-auth stores the ciphertext and never opens it.
 */

import type { SharedProviderCredential } from "@prisma/client";
import { prisma } from "../db.js";
import type { SealedCredential } from "../lib/data-plane.js";
import { sharedCredentialScope, type CredentialScope } from "../lib/provider-credential-scope.js";

export type EffectiveSharedCredRow = SharedProviderCredential & { vaultScope: CredentialScope };

const effective = (row: SharedProviderCredential | null): EffectiveSharedCredRow | null => (row ? { ...row, vaultScope: sharedCredentialScope(row) } : null);

export const sharedProviderCredentialRepository = {
  findById: async (id: string): Promise<EffectiveSharedCredRow | null> =>
    effective(await prisma.sharedProviderCredential.findUnique({ where: { id } })),

  /** The org's shared credentials. */
  listByOrg: (orgId: string) =>
    prisma.sharedProviderCredential.findMany({
      where: { orgId },
      include: {
        agentBindings: {
          select: { agentId: true, provider: true, model: true, agent: { select: { slug: true, name: true } } },
        },
      },
      orderBy: [{ provider: "asc" }, { name: "asc" }],
    }),

  /**
   * A new shared credential with no key yet: its id is part of the vault scope, so the data plane
   * seals the key for it afterwards (credentials/copy or obtain) and replaceKey stores it. The
   * owner's own row of that name still without a key (they didn't approve the copy) is used again.
   */
  create: async (data: {
    orgId: string;
    provider: string;
    name: string;
    model: string | null;
    baseUrl: string | null;
    authType: string | null;
    reasoningEffort: string | null;
    ownerUserId: string;
  }): Promise<SharedProviderCredential> => {
    const { orgId, provider, name, ownerUserId, ...settings } = data;
    const [again] = await prisma.sharedProviderCredential.updateManyAndReturn({ where: { orgId, provider, name, ownerUserId, encryptedKey: null }, data: settings });
    return again ?? prisma.sharedProviderCredential.create({ data: { ...data, encryptedKey: null, iv: null, authTag: null } });
  },

  /** Keep the key sealed for `ownerUserId` with them as the owner (and its `authType`, when given), on `row` as it was read; false when it changed since. */
  replaceKey: async (row: { id: string; orgId: string; ownerUserId: string }, ownerUserId: string, sealed: SealedCredential, authType?: string | null): Promise<boolean> =>
    (await prisma.sharedProviderCredential.updateMany({
      where: { id: row.id, orgId: row.orgId, ownerUserId: row.ownerUserId },
      data: { ownerUserId, encryptedKey: sealed.ciphertext, iv: null, authTag: null, facts: sealed.facts, ...(authType !== undefined ? { authType } : {}) },
    })).count === 1,

  delete: (id: string) => prisma.sharedProviderCredential.delete({ where: { id } }),

  countBindings: (id: string) =>
    prisma.agentProviderCredentials.count({ where: { sharedCredentialId: id } }),
};
