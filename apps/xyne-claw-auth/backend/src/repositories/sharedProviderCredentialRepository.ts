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

import { Prisma, type SharedProviderCredential } from "@prisma/client";
import { prisma } from "../db.js";
import type { SealedCredential } from "../lib/data-plane.js";
import { conflict } from "../lib/http.js";
import { sharedCredentialScope, type CredentialScope } from "../lib/provider-credential-scope.js";

/** What a shared credential keeps next to its key. */
export type SharedCredSettings = Pick<SharedProviderCredential, "model" | "baseUrl" | "authType" | "reasoningEffort">;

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
   * owner's own row of that name still without a key (they didn't approve the copy) is used again,
   * unless an agent or a person is bound to it. 409 when the name is taken.
   */
  create: async (data: { orgId: string; provider: string; name: string; ownerUserId: string } & SharedCredSettings): Promise<SharedProviderCredential> => {
    const { orgId, provider, name, ownerUserId, ...settings } = data;
    const unfinished = async () =>
      (await prisma.sharedProviderCredential.updateManyAndReturn({
        where: { orgId, provider, name, ownerUserId, encryptedKey: null, agentBindings: { none: {} }, userBindings: { none: {} } },
        data: settings,
      }))[0];
    const again = await unfinished();
    if (again) return again;
    try {
      return await prisma.sharedProviderCredential.create({ data: { ...data, encryptedKey: null, iv: null, authTag: null } });
    } catch (err) {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
      // The name is taken, maybe by the owner's other share just now.
      const made = await unfinished();
      if (made) return made;
      throw conflict("A shared credential with this name already exists");
    }
  },

  /**
   * Keep the key sealed for `ownerUserId` with them as the owner and its source's `settings`, on `row` as it
   * was read; false when it changed since, or has a key already and this isn't `takesOver`.
   */
  replaceKey: async (row: { id: string; orgId: string; ownerUserId: string }, ownerUserId: string, sealed: SealedCredential, settings: Partial<SharedCredSettings>, takesOver = false): Promise<boolean> =>
    (await prisma.sharedProviderCredential.updateMany({
      where: { id: row.id, orgId: row.orgId, ownerUserId: row.ownerUserId, ...(takesOver ? {} : { encryptedKey: null }) },
      data: { ownerUserId, encryptedKey: sealed.ciphertext, iv: null, authTag: null, facts: sealed.facts, ...settings },
    })).count === 1,

  delete: (id: string) => prisma.sharedProviderCredential.delete({ where: { id } }),

  countBindings: (id: string) =>
    prisma.agentProviderCredentials.count({ where: { sharedCredentialId: id } }),
};
