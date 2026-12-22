import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { peek } from "../acl/principal.js";

// Every method is scoped to one org. Rows with no org (from before profiles were per org) are never read.
export const sandboxRepoConfigRepository = {
  list: (orgId: string) => prisma.sandboxRepoConfig.findMany({ where: { orgId }, orderBy: { key: "asc" } }),

  /** Every org's rows, for the all-orgs template list (loadRuntimeRepoConfigs); never shown to a person. */
  listAllOrgs: () => prisma.sandboxRepoConfig.findMany({ where: { orgId: { not: null } }, orderBy: { key: "asc" } }),

  find: (orgId: string, key: string) => prisma.sandboxRepoConfig.findUnique({ where: { orgId_key: { orgId, key } } }),

  /**
   * Whether any org has a row under `key`: a workspace's own profile key stays unique across orgs
   * for the all-orgs template list. A peek across every org, which answers only taken or free.
   */
  keyTakenInAnyOrg: async (key: string) => {
    const where = { key, orgId: { not: null } };
    return !!(await peek("SandboxRepoConfig", where, () => prisma.sandboxRepoConfig.findFirst({ where, select: { id: true } })));
  },

  // Plain insert: a key taken meanwhile fails with P2002 instead of being overwritten.
  create: (orgId: string, key: string, config: Prisma.InputJsonValue, workspaceId: string, userId: string) =>
    prisma.sandboxRepoConfig.create({
      data: { orgId, key, config, enabled: true, updatedByUserId: userId, workspaceId, createdByUserId: userId },
    }),

  // workspaceId and createdByUserId are set on create only; an update never moves a profile.
  upsert: (
    orgId: string,
    key: string,
    config: Prisma.InputJsonValue,
    enabled: boolean,
    updatedByUserId: string | null,
    owner: { workspaceId?: string | null; createdByUserId?: string | null } = {},
  ) =>
    prisma.sandboxRepoConfig.upsert({
      where: { orgId_key: { orgId, key } },
      create: {
        orgId,
        key,
        config,
        enabled,
        updatedByUserId,
        workspaceId: owner.workspaceId ?? null,
        createdByUserId: owner.createdByUserId ?? updatedByUserId,
      },
      update: { config, enabled, updatedByUserId },
    }),

  setEnabled: (orgId: string, key: string, enabled: boolean, updatedByUserId: string | null) =>
    prisma.sandboxRepoConfig.update({ where: { orgId_key: { orgId, key } }, data: { enabled, updatedByUserId } }),

  listUnowned: (orgId: string, keys?: string[]) =>
    prisma.sandboxRepoConfig.findMany({
      where: { orgId, workspaceId: null, ...(keys ? { key: { in: keys } } : {}) },
      select: { key: true },
      orderBy: { key: "asc" },
    }),

  assignWorkspace: (orgId: string, keys: string[], workspaceId: string) =>
    prisma.sandboxRepoConfig.updateMany({ where: { orgId, key: { in: keys }, workspaceId: null }, data: { workspaceId } }),

  delete: (orgId: string, key: string) => prisma.sandboxRepoConfig.delete({ where: { orgId_key: { orgId, key } } }),
};
