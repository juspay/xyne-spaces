/**
 * The parts of an app's guest APIs its bot can't do under its own ACL (it is an ordinary org
 * member): other people's org_members rows, and the guest token check, which runs before any
 * request user exists. apps/core/guestUtils decides what the app may touch.
 */
import type { InstalledApps, OrgMember } from '@prisma/client';
import type { GuestTokenClaims } from '@/auth/core/tokens/guestToken';
import type { GuestApp } from '@/apps/core/guestUtils';
import { db } from '@/database/client';
import { repositories } from '@/database/repositories';
import { asService } from './base';
import type { DbUser } from '@/database/db';

/** Other people's org memberships, to tell who has left the org; the bot only sees its own. */
export function findOrgMembers(app: GuestApp, memberIds: string[]): Promise<Pick<OrgMember, 'memberId' | 'leftAt'>[]> {
  return asService(['OrgMember'], "app guests: read whether these people have left the org", app.botUserId, app.workspaceId, async () =>
    // Awaited here: a Prisma query runs when awaited, and must run inside this scope.
    await db.orgMember.findMany({ where: { memberId: { in: memberIds } }, select: { memberId: true, leftAt: true } }),
  );
}

/**
 * A guest token is checked before any request user exists; the rows are read in the workspace
 * the signed token names, keyed by its own ids.
 */
export function loadGuestTokenRows(claims: GuestTokenClaims): Promise<{
  user: DbUser | null;
  member: OrgMember | null;
  install: InstalledApps | null;
  bot: DbUser | null;
  permissions: string[];
}> {
  return asService(
    ['User', 'OrgMember', 'InstalledApps', 'InstalledAppPermission'],
    'Spaces token auth: no request user yet; scoped to the workspace in the verified token',
    claims.sub,
    claims.workspaceId,
    async () => {
      const install = await db.installedApps.findUnique({ where: { id: claims.app } });
      return {
        user: await db.user.findUnique({ where: { id: claims.sub } }),
        member: await db.orgMember.findUnique({ where: { memberId: claims.memberId } }),
        install,
        bot: install ? await db.user.findUnique({ where: { id: install.userId } }) : null,
        permissions: install
          ? (await repositories.appPermissions.getGrantedPermissionsWithMeta(install.id)).effectiveNames
          : [],
      };
    },
  );
}
