import crypto from 'crypto';
import { OrgRole } from '@xyne/shared';
import { db } from '@/database/client';
import { currentWorkspaceScope } from '@/database/tenant/context';
import type { Db } from '@/database/db';
import { hashPassword } from '@/utils/passwordUtils';
import { getPasswordHash, setPasswordHash } from '@/services/orgMemberCredentialService';
import { inWorkspace } from '../base';

/**
 * The invitee's active org membership, in any org, not just the caller's. Awaited inside the
 * scope: Prisma promises are lazy, so awaiting outside would run the query back in the request
 * context, where OrgMembersACL scopes it to the caller's own membership.
 */
export function findActiveOrgMemberByEmail(prisma: Db, email: string) {
  return inWorkspace(
    ['OrgMember'],
    "invite: looks the invitee up across any org, not just the caller's",
    currentWorkspaceScope(),
    async () => {
      return await prisma.orgMember.findFirst({
        where: { email, leftAt: null },
      });
    },
  );
}

/** The invitee's org membership row (left or not), looked up above the caller's own scope. */
export function findOrgMemberByEmail(prisma: Db, email: string) {
  return inWorkspace(
    ['OrgMember'],
    "guest invite: the invitee's org membership, not the caller's",
    currentWorkspaceScope(),
    async () => {
      return await prisma.orgMember.findUnique({
        where: { email },
      });
    },
  );
}

/**
 * Ensures the org member has a password: when none is set, generates a temporary one, stores its
 * hash and returns the plaintext for the invitation email; null when they already have one, which is
 * never overwritten. The row is the invitee's, not the caller's.
 */
export function generateOrgMemberTempPassword(prisma: Db, email: string): Promise<string | null> {
  return inWorkspace(
    ['OrgMember'],
    "invite: sets a temporary password on the invitee's org membership, not the caller's",
    currentWorkspaceScope(),
    async () => {
      const orgMember = await prisma.orgMember.findUnique({
        where: { email: email.toLowerCase() },
        select: { memberId: true, orgId: true },
      });

      if (!orgMember) {
        throw new Error(`orgMember not found for ${email}`);
      }

      if (await getPasswordHash(orgMember.memberId)) return null;

      const tempPassword = crypto.randomBytes(12).toString('base64url'); // ~16 chars
      const hashed = await hashPassword(tempPassword);

      await setPasswordHash({ memberId: orgMember.memberId, orgId: orgMember.orgId, passwordHash: hashed });

      return tempPassword;
    },
  );
}

/**
 * A GUEST membership for a guest invitee who has none, so the invite can carry a temporary
 * password. The row is the invitee's, not the caller's; acceptance reuses it.
 */
export function createGuestOrgMember(
  prisma: Db,
  data: { orgId: string; email: string; invitedBy: string },
): Promise<{ memberId: string }> {
  return inWorkspace(
    ['OrgMember'],
    "guest invite: creates the invitee's org membership, not the caller's",
    currentWorkspaceScope(),
    async () => {
      return await prisma.orgMember.create({
        data: { orgId: data.orgId, email: data.email.toLowerCase(), role: OrgRole.GUEST, invitedBy: data.invitedBy },
        select: { memberId: true },
      });
    },
  );
}

/**
 * Throws OrgMemberLimitError when the org has no free seat for `email` (an existing active
 * member always fits). Counts every seat in the org, not just the caller's own.
 */
export function assertOrgMemberLimitInWorkspace(
  prisma: Db,
  orgMemberLimit: number | null,
  orgId: string,
  email?: string,
): Promise<void> {
  return inWorkspace(
    ['OrgMember'],
    "org seat limit: counts every seat in the org, not just the caller's own",
    currentWorkspaceScope(),
    async () => {
      if (orgMemberLimit === null) {
        return;
      }

      const normalizedEmail = email?.trim().toLowerCase();
      if (normalizedEmail) {
        const existingMember = await prisma.orgMember.findFirst({
          where: {
            orgId,
            email: normalizedEmail,
            leftAt: null,
          },
          select: { memberId: true },
        });

        if (existingMember) {
          return;
        }
      }

      const activeMemberCount = await prisma.orgMember.count({
        where: {
          orgId,
          leftAt: null,
        },
      });

      if (activeMemberCount >= orgMemberLimit) {
        // Lazy: organizationDomainService imports this file.
        const { OrgMemberLimitError } = await import('@/services/organizationDomainService');
        throw new OrgMemberLimitError(orgId, orgMemberLimit);
      }
    },
  );
}

/** The user row whose resource access is being reconciled, whoever's it is. */
export function findUserForPermissionReconcile(userId: string) {
  return inWorkspace(
    ['User'],
    "permission reconcile: reads the target user's role, not the caller's",
    currentWorkspaceScope(),
    async () =>
      db.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true, role: true, workspaceId: true },
      }),
  );
}

/** Whether `email` is an active org member with one of `adminRoles` in an org linked to the workspace. */
export function isOrgAdminForWorkspace(
  workspaceId: string,
  email: string,
  adminRoles: readonly string[],
): Promise<boolean> {
  return inWorkspace(
    ['WorkspaceOrganization', 'OrgMember'],
    "permission reconcile: reads the target user's org role, not the caller's",
    currentWorkspaceScope(),
    async () => {
      const links = await db.workspaceOrganization.findMany({
        where: { workspaceId, leftAt: null },
        select: { orgId: true },
      });
      if (links.length === 0) return false;
      const member = await db.orgMember.findFirst({
        where: {
          orgId: { in: links.map((l) => l.orgId) },
          email: { equals: email, mode: 'insensitive' },
          leftAt: null,
        },
        select: { role: true },
      });
      return !!member && adminRoles.includes(member.role);
    },
  );
}

/**
 * Every workspace-user row for `email` across the workspaces linked to an org. Org-wide by
 * design: this fans out across every workspace in the org, above the caller's own workspace.
 */
export function findOrgUsersByEmail(orgId: string, email: string) {
  return inWorkspace(
    ['WorkspaceOrganization', 'User'],
    "org role change: fans out across every workspace in the org, above the caller's own",
    currentWorkspaceScope(),
    async () => {
      const links = await db.workspaceOrganization.findMany({
        where: { orgId, leftAt: null },
        select: { workspaceId: true },
      });
      if (links.length === 0) return [];

      return db.user.findMany({
        where: {
          workspaceId: { in: links.map((l) => l.workspaceId) },
          email: { equals: email, mode: 'insensitive' },
        },
        select: { id: true },
      });
    },
  );
}

/**
 * Provisions an approved join requester's org membership (as MEMBER) and returns the row it
 * had before. The membership is the requester's, not the reviewer's.
 */
export function provisionApprovedJoinRequestOrgMember(prisma: Db, email: string, orgId: string) {
  return inWorkspace(
    ['OrgMember'],
    "join request approval: provisions the requester's membership, not the reviewer's",
    currentWorkspaceScope(),
    async () => {
      const current = await prisma.orgMember.findUnique({
        where: { email },
        select: { memberId: true, role: true },
      });

      await prisma.orgMember.upsert({
        where: { email },
        create: {
          orgId,
          email,
          role: OrgRole.MEMBER,
          leftAt: null,
        },
        update: {
          orgId,
          role: OrgRole.MEMBER,
          leftAt: null,
        },
      });

      return current;
    },
  );
}
