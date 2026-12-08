/**
 * Org-level shared provider credentials ("Team Codex" etc.) — stored ONCE and
 * bound to selected agents via AgentProviderCredentials.sharedCredentialId.
 *
 * Why: per-agent copies of one ChatGPT-account OAuth bundle invalidate each
 * other (every re-auth/refresh of one copy revokes the others' sessions —
 * the 2026-07-14 "codex not working" incident). A shared row means exactly
 * one live provider session per credential; OAuth refresh persists back HERE.
 *
 * Admin-managed (routes/admin.ts). The key is sealed by the vault for the row's
 * org and owner (provider-credential-vault.ts); every shared credential has both.
 */

import type { SharedProviderCredential } from "@prisma/client";
import { prisma } from "../db.js";
import { sharedCredentialScope, type CredentialFields, type CredentialScope } from "../lib/provider-credential-scope.js";

export type EffectiveSharedCredRow = SharedProviderCredential & { vaultScope: CredentialScope };

const effective = (row: SharedProviderCredential | null): EffectiveSharedCredRow | null => (row ? { ...row, vaultScope: sharedCredentialScope(row) } : null);

/** Seal `secret` for the shared row `row` (sealed with its baseUrl and authType). */
async function sealFor(row: { id: string; orgId: string; ownerUserId: string; provider: string }, secret: string, p: CredentialFields) {
  const { sealProviderSecret } = await import("../lib/provider-credential-vault.js");
  return sealProviderSecret(sharedCredentialScope(row), row.provider, secret, p);
}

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

  /** A new shared credential holding `secret`, sealed for it (its id is part of the scope). */
  create: async (data: {
    orgId: string;
    provider: string;
    name: string;
    model: string | null;
    baseUrl: string | null;
    authType: string | null;
    reasoningEffort: string | null;
    ownerUserId: string;
  }, secret: string) => {
    const row = await prisma.sharedProviderCredential.create({ data: { ...data, encryptedKey: null, iv: null, authTag: null } });
    return prisma.sharedProviderCredential.update({ where: { id: row.id }, data: await sealFor(row, secret, data) });
  },

  /** OAuth-refresh write-back: rotate the stored bundle in place. */
  persistBundle: async (id: string, secret: string) => {
    const row = await prisma.sharedProviderCredential.findUniqueOrThrow({ where: { id } });
    return prisma.sharedProviderCredential.update({ where: { id }, data: await sealFor(row, secret, row) });
  },

  /** Replace key material + auth metadata (adopt/re-auth path). */
  updateCredential: async (
    id: string,
    fields: { authType: string | null; model?: string | null; baseUrl?: string | null; reasoningEffort?: string | null },
    secret: string,
  ) => {
    const row = await prisma.sharedProviderCredential.findUniqueOrThrow({ where: { id } });
    const p = { baseUrl: fields.baseUrl !== undefined ? fields.baseUrl : row.baseUrl, authType: fields.authType };
    return prisma.sharedProviderCredential.update({ where: { id }, data: { ...fields, ...(await sealFor(row, secret, p)) } });
  },

  delete: (id: string) => prisma.sharedProviderCredential.delete({ where: { id } }),

  countBindings: (id: string) =>
    prisma.agentProviderCredentials.count({ where: { sharedCredentialId: id } }),
};
