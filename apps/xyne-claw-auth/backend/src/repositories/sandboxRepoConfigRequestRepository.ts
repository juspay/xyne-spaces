import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { peek } from "../acl/principal.js";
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
function leaveQueue(orgId: string, id: string, audit: AuditLogEntry, confirm: () => Promise<void> = async () => undefined): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const deleted = await tx.sandboxRepoConfigRequest.deleteMany({ where: { id, orgId, status: "pending" } });
    if (deleted.count !== 1) return false;
    await tx.agentAuditLog.create({ data: auditLogData(audit) });
    await confirm();
    return true;
  }, DATA_PLANE_TRANSACTION);
}

/** The requests of one Claw org: every function but `waitingInAnyOrg` sees and changes that org's rows only. */
export const sandboxRepoConfigRequestRepository = {
  find: (orgId: string, id: string) => prisma.sandboxRepoConfigRequest.findFirst({ where: { id, orgId } }),

  list: (orgId: string, status?: string) =>
    prisma.sandboxRepoConfigRequest.findMany({ where: { orgId, ...(status ? { status } : {}) }, orderBy: { createdAt: "desc" }, take: 200 }),

  create: (data: { id: string; orgId: string; key: string; workspaceId: string; fields: Prisma.InputJsonValue; requestedByUserId: string }) =>
    prisma.sandboxRepoConfigRequest.create({ data: { ...data, status: "pending" } }),

  /**
   * A request just saved taken out again, as the data plane did not keep what came with it: the org's waiting row with
   * this id, and no other. No audit entry, as none was written for it. False when there was no such row (an admin
   * rejected it meanwhile).
   */
  discard: async (orgId: string, id: string): Promise<boolean> =>
    (await prisma.sandboxRepoConfigRequest.deleteMany({ where: { id, orgId, status: "pending" } })).count === 1,

  /** A request waiting for review under a name (an approved one is the data plane's: sandbox-profile-store.ts). */
  activeForKey: (orgId: string, key: string) =>
    prisma.sandboxRepoConfigRequest.findFirst({ where: { orgId, key, status: { in: ["pending", "approved"] } }, orderBy: { createdAt: "asc" } }),

  /**
   * The id of a request waiting under a name, whichever org asked: an environment's name is one for the whole cluster.
   * A peek across every org (acl/principal.ts), which answers only the id.
   */
  waitingInAnyOrg: async (key: string): Promise<string | null> => {
    const where = { key, status: "pending" };
    const row = await peek("SandboxRepoConfigRequest", where, () => prisma.sandboxRepoConfigRequest.findFirst({ where, select: { id: true }, orderBy: { createdAt: "asc" } }));
    return row?.id ?? null;
  },

  /** A rejection: the row deleted, its audit entry written, then confirm (the data plane drops what it keeps for the request). */
  reject: (orgId: string, input: { id: string; audit: AuditLogEntry }, confirm: () => Promise<void>): Promise<boolean> => leaveQueue(orgId, input.id, input.audit, confirm),

  /**
   * An approval: the row deleted, its audit entry written, then the data plane's approval (confirm: the passkey
   * checked there, the vault signs the settings and keeps the record). claw-auth writes no profile row.
   */
  approve: (orgId: string, input: { id: string; audit: AuditLogEntry }, confirm: () => Promise<void>): Promise<boolean> => leaveQueue(orgId, input.id, input.audit, confirm),

  /** How many requests of this person wait, without one of them. */
  otherPending: (orgId: string, userId: string, exceptId: string): Promise<number> =>
    prisma.sandboxRepoConfigRequest.count({ where: { orgId, requestedByUserId: userId, status: "pending", id: { not: exceptId } } }),

  /**
   * A Spaces workspace of the org as claw-auth knows it (its connected_surfaces row), and one person's place in it: a
   * member when they have an active identity there, with their role in the org. null for a workspace the org hasn't.
   */
  workspacePlace: async (orgId: string, workspaceId: string, userId: string) => {
    const workspace = await prisma.connectedSurface.findFirst({
      where: { orgId, surfaceId: "spaces", surfaceTenantId: workspaceId },
      select: { config: true },
      orderBy: { createdAt: "asc" },
    });
    if (!workspace) return null;
    const [identity, membership] = await Promise.all([
      prisma.userSurfaceIdentity.findFirst({ where: { surfaceId: "spaces", surfaceWorkspaceId: workspaceId, userId, status: "ACTIVE" }, select: { id: true } }),
      prisma.orgMember.findUnique({ where: { userId_orgId: { userId, orgId } }, select: { role: true, leftAt: true } }),
    ]);
    const config = workspace.config;
    const name = config && typeof config === "object" && !Array.isArray(config) ? config["name"] : null;
    return { name: typeof name === "string" && name.trim() ? name.trim() : null, member: identity !== null, role: membership && !membership.leftAt ? membership.role : null };
  },

  /**
   * Whether a person is a member of a Spaces workspace: they have an active identity there (routes/spaces-sync.ts), the
   * same row workspacePlace reads.
   */
  isWorkspaceMember: async (workspaceId: string, userId: string): Promise<boolean> =>
    (await prisma.userSurfaceIdentity.findFirst({ where: { surfaceId: "spaces", surfaceWorkspaceId: workspaceId, userId, status: "ACTIVE" }, select: { id: true } })) !== null,

  /** Name and email of the people on a list of requests. */
  people: (ids: string[]) =>
    ids.length === 0 ? Promise.resolve([]) : prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } }),
};
