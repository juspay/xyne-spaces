import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { auditLogData, type AuditLogEntry } from "./auditLogRepository.js";

/**
 * How long a transaction that waits on the data plane may stay open: its call times out at 10 s
 * (lib/data-plane.ts), and the writes before it are a few rows.
 */
export const DATA_PLANE_TRANSACTION = { timeout: 15_000 };

/**
 * A waiting request leaves the queue: approved (its environment is the vault's record now) or rejected. In one
 * transaction the row is deleted (only if it is still pending), its audit entry is written, and then `confirm` runs
 * (an approval: the data plane's; a rejection: its tokens dropped there). Nothing is kept unless it agrees; false when
 * the request was no longer pending (confirm not run).
 */
function leaveQueue(id: string, audit: AuditLogEntry, confirm: () => Promise<void> = async () => undefined): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const deleted = await tx.sandboxRepoConfigRequest.deleteMany({ where: { id, status: "pending" } });
    if (deleted.count !== 1) return false;
    await tx.agentAuditLog.create({ data: auditLogData(audit) });
    await confirm();
    return true;
  }, DATA_PLANE_TRANSACTION);
}

export const sandboxRepoConfigRequestRepository = {
  find: (id: string) => prisma.sandboxRepoConfigRequest.findUnique({ where: { id } }),

  list: (status?: string) =>
    prisma.sandboxRepoConfigRequest.findMany({ where: status ? { status } : {}, orderBy: { createdAt: "desc" }, take: 200 }),

  create: (data: { id?: string; key: string; workspaceId: string; fields: Prisma.InputJsonValue; requestedByUserId: string }) =>
    prisma.sandboxRepoConfigRequest.create({ data: { ...data, status: "pending" } }),

  /** A request waiting for review under a name (an approved one is the data plane's: sandbox-profile-store.ts). */
  activeForKey: (key: string) =>
    prisma.sandboxRepoConfigRequest.findFirst({ where: { key, status: { in: ["pending", "approved"] } }, orderBy: { createdAt: "asc" } }),

  /** A rejection: the row deleted, its audit entry written, then confirm (the data plane drops the request's tokens). */
  reject: (input: { id: string; audit: AuditLogEntry }, confirm: () => Promise<void>): Promise<boolean> => leaveQueue(input.id, input.audit, confirm),

  /**
   * An approval: the row deleted, its audit entry written, then the data plane's approval (confirm: the passkey
   * checked there, the vault signs the settings and keeps the record). claw-auth writes no profile row.
   */
  approve: (input: { id: string; audit: AuditLogEntry }, confirm: () => Promise<void>): Promise<boolean> => leaveQueue(input.id, input.audit, confirm),

  /** How many requests of this person wait, without one of them. */
  otherPending: (userId: string, exceptId: string): Promise<number> =>
    prisma.sandboxRepoConfigRequest.count({ where: { requestedByUserId: userId, status: "pending", id: { not: exceptId } } }),

  /**
   * A Spaces workspace as claw-auth knows it (its connected_surfaces row), and one person's place in it: a member when
   * they have an active identity there, with their role in the workspace's organization. null for an unknown workspace.
   */
  workspacePlace: async (workspaceId: string, userId: string) => {
    const workspace = await prisma.connectedSurface.findFirst({
      where: { surfaceId: "spaces", surfaceTenantId: workspaceId },
      select: { orgId: true, config: true },
      orderBy: { createdAt: "asc" },
    });
    if (!workspace) return null;
    const [identity, membership] = await Promise.all([
      prisma.userSurfaceIdentity.findFirst({ where: { surfaceId: "spaces", surfaceWorkspaceId: workspaceId, userId, status: "ACTIVE" }, select: { id: true } }),
      prisma.orgMember.findUnique({ where: { userId_orgId: { userId, orgId: workspace.orgId } }, select: { role: true, leftAt: true } }),
    ]);
    const config = workspace.config;
    const name = config && typeof config === "object" && !Array.isArray(config) ? config["name"] : null;
    return { name: typeof name === "string" && name.trim() ? name.trim() : null, member: identity !== null, role: membership && !membership.leftAt ? membership.role : null };
  },

  /** Name and email of the people on a list of requests. */
  people: (ids: string[]) =>
    ids.length === 0 ? Promise.resolve([]) : prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } }),
};
