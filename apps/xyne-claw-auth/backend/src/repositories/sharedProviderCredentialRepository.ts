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
import { conflict } from "../lib/http.js";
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
   * seals the key for it afterwards (credentials/copy or obtain) and writeSealed stores it.
   */
  create: (data: {
    orgId: string;
    provider: string;
    name: string;
    model: string | null;
    baseUrl: string | null;
    authType: string | null;
    reasoningEffort: string | null;
    ownerUserId: string;
  }) => prisma.sharedProviderCredential.create({ data: { ...data, encryptedKey: null, iv: null, authTag: null } }),

  /**
   * Take over the row with an agent's own key (re-auth path): `ownerUserId` becomes its owner, with
   * the key the data plane sealed for them, and the agent is bound to it. All of it or none: a 409
   * when the row's owner or the agent's key is no longer the one that was read (a token refresh
   * stores a new one), so the two never hold different sessions.
   */
  adopt: (
    row: { id: string; ownerUserId: string },
    agent: { agentId: string; provider: string; encryptedKey: string; authType: string | null },
    ownerUserId: string,
    sealed: SealedCredential,
  ) =>
    prisma.$transaction(async (tx) => {
      const filled = await tx.sharedProviderCredential.updateMany({
        where: { id: row.id, ownerUserId: row.ownerUserId },
        data: { ownerUserId, encryptedKey: sealed.ciphertext, iv: null, authTag: null, facts: sealed.facts, authType: agent.authType },
      });
      // The agent keeps its model and effort as overrides.
      const bound = await tx.agentProviderCredentials.updateMany({
        where: { agentId: agent.agentId, provider: agent.provider, sharedCredentialId: null, encryptedKey: agent.encryptedKey },
        data: { sharedCredentialId: row.id, encryptedKey: null, iv: null, authTag: null },
      });
      if (!filled.count || !bound.count) throw conflict("The credential changed while it was being copied; try again");
    }),

  delete: (id: string) => prisma.sharedProviderCredential.delete({ where: { id } }),

  countBindings: (id: string) =>
    prisma.agentProviderCredentials.count({ where: { sharedCredentialId: id } }),
};
