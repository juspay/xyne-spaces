import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";

export interface ApproveSandboxRepoConfigRequest {
  id: string;
  reviewerId: string;
  proxyPort: number | null;
  files: Prisma.InputJsonValue;
  filesFingerprint: string;
  /** The live row this approval writes. */
  key: string;
  workspaceId: string;
  config: Prisma.InputJsonValue;
  requestedByUserId: string;
}

export const sandboxRepoConfigRequestRepository = {
  find: (id: string) => prisma.sandboxRepoConfigRequest.findUnique({ where: { id } }),

  list: (status?: string) =>
    prisma.sandboxRepoConfigRequest.findMany({ where: status ? { status } : {}, orderBy: { createdAt: "desc" }, take: 200 }),

  create: (data: { key: string; workspaceId: string; fields: Prisma.InputJsonValue; requestedByUserId: string }) =>
    prisma.sandboxRepoConfigRequest.create({ data: { ...data, status: "pending" } }),

  /** A request that still holds its name: one waiting for review, or one that was approved. */
  activeForKey: (key: string) =>
    prisma.sandboxRepoConfigRequest.findFirst({ where: { key, status: { in: ["pending", "approved"] } }, orderBy: { createdAt: "asc" } }),

  usedProxyPorts: async (): Promise<number[]> => {
    const rows = await prisma.sandboxRepoConfigRequest.findMany({ where: { proxyPort: { not: null } }, select: { proxyPort: true } });
    return rows.flatMap((row) => (row.proxyPort === null ? [] : [row.proxyPort]));
  },

  /** False when the request was no longer pending: nothing was written. */
  reject: async (id: string, reviewerId: string, note: string | null): Promise<boolean> => {
    const updated = await prisma.sandboxRepoConfigRequest.updateMany({
      where: { id, status: "pending" },
      data: { status: "rejected", reviewedByUserId: reviewerId, reviewedAt: new Date(), reviewNote: note },
    });
    return updated.count === 1;
  },

  /**
   * One transaction: the request becomes approved (only if it is still pending) and its live row is
   * inserted. A plain insert: a name taken meanwhile fails with P2002 and the request stays pending.
   * False when the request was no longer pending.
   */
  approve: (input: ApproveSandboxRepoConfigRequest): Promise<boolean> =>
    prisma.$transaction(async (tx) => {
      const updated = await tx.sandboxRepoConfigRequest.updateMany({
        where: { id: input.id, status: "pending" },
        data: {
          status: "approved",
          reviewedByUserId: input.reviewerId,
          reviewedAt: new Date(),
          proxyPort: input.proxyPort,
          files: input.files,
          filesFingerprint: input.filesFingerprint,
        },
      });
      if (updated.count !== 1) return false;
      await tx.sandboxRepoConfig.create({
        data: {
          key: input.key,
          config: input.config,
          enabled: true,
          workspaceId: input.workspaceId,
          createdByUserId: input.requestedByUserId,
          updatedByUserId: input.reviewerId,
          approvedRequestId: input.id,
          // what the template rule holds this environment's disk to; no later save writes it
          approvedConfig: input.config,
          filesFingerprint: input.filesFingerprint,
        },
      });
      return true;
    }),

  /**
   * The saved files of an approved request, replaced (a renewed build note). Only when the row is
   * still approved and has not changed since `updatedAt`; false otherwise, and nothing is written.
   */
  replaceFiles: async (input: { id: string; files: Prisma.InputJsonValue; updatedAt: Date }): Promise<boolean> => {
    const updated = await prisma.sandboxRepoConfigRequest.updateMany({
      where: { id: input.id, status: "approved", updatedAt: input.updatedAt },
      // a new stamp, so a second write that read the row before this one is refused by the same check
      data: { files: input.files, updatedAt: new Date() },
    });
    return updated.count === 1;
  },

  /** Name and email of the people on a list of requests. */
  people: (ids: string[]) =>
    ids.length === 0 ? Promise.resolve([]) : prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } }),
};
