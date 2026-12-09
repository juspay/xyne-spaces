import { repositories } from '@/database/repositories';
import { asSystem } from './base';

/**
 * The app-token check (apps/middelware/authenticator.ts) runs before req.user exists, so the
 * scope req.user would give cannot exist either. These are its reads, run as system: the
 * installed app and its signing secret before the JWT is verified, then the token's user,
 * org member and the install's permissions once it is. After it sets req.user, every later
 * query in the request is scoped by that user.
 */

/** The install named by the unverified token, and its app (for the signing secret). */
export function findAppSigningCredentials(appId: string, userId: string) {
  return asSystem(
    ['InstalledApps', 'Apps'],
    'app-token check: the install and its signing secret, read to verify the JWT before req.user exists',
    async () => {
      const installedApp = await repositories.installedApps.findFirst({ where: { appId, userId } });
      if (!installedApp) return null;
      const app = await repositories.apps.findById(appId);
      return { installedApp, app };
    },
  );
}

/** The verified token's install permissions, user and org member. */
export function findAppPrincipal(installedAppId: string, userId: string) {
  return asSystem(
    ['InstalledAppPermission', 'AppPermission', 'User', 'OrgMember'],
    'app-token check: the verified token\'s permissions, user and org member, read before req.user exists',
    async () => {
      const permissions = await repositories.appPermissions.getGrantedPermissionsWithMeta(installedAppId);
      const user = await repositories.users.findById(userId);
      const orgMember = user ? await repositories.orgMembers.findById(user.orgMemberId) : null;
      return { permissions, user, orgMember };
    },
  );
}
