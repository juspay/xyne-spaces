import type { RequestHandler } from 'express';
import { db } from '@/database/client';
import { repositories } from '@/database/repositories';
import { asService, inWorkspace, inWorkspaceRoute, type TableName } from './base';
import { resolveWorkspaceIdFromModel } from './tenantUtils';

// Scopes used by the request pipeline itself (framework/api.ts, auth/core/logins/auth.ts and the app-token
// authenticator). Kept apart from appCoreServices.ts, which imports controllers: those import
// framework/api.ts, so sharing a file with them made an import cycle at startup.

// ─── auth/core/logins/appAuthenticator.ts ──────────────────────────────────────────

type TokenWorkspaceScope = { userId: string; workspaceId: string } | null;
const APP_AUTH_TABLES: TableName[] = ['InstalledApps', 'Apps', 'AppPermission', 'User', 'OrgMember'];
const APP_AUTH_REASON = "app auth: load the token's app, permissions, user and org member, in the token user's workspace";

/** Relocated from auth/core/logins/appAuthenticator.ts. The token's installed-app lookup runs in its user's workspace. */
export function findInstalledAppForAppTokenData(scope: TokenWorkspaceScope, appId: string, userId: string) {
  return inWorkspace(APP_AUTH_TABLES, APP_AUTH_REASON, scope, async () => await repositories.installedApps.findFirst({
    where: { appId, userId },
  }));
}

/** Relocated from auth/core/logins/appAuthenticator.ts. The token's app lookup (signing secret) runs in its user's workspace. */
export function findAppForAppTokenData(scope: TokenWorkspaceScope, appId: string) {
  return inWorkspace(APP_AUTH_TABLES, APP_AUTH_REASON, scope, async () => await repositories.apps.findById(appId));
}

/** Relocated from auth/core/logins/appAuthenticator.ts. The token's granted permissions load in its user's workspace. */
export function getGrantedPermissionsForAppTokenData(scope: TokenWorkspaceScope, installedAppId: string) {
  return inWorkspace(APP_AUTH_TABLES, APP_AUTH_REASON, scope, async () => await repositories.appPermissions.getGrantedPermissionsWithMeta(installedAppId));
}

/** Relocated from auth/core/logins/appAuthenticator.ts. The token's user loads in its user's workspace. */
export function findUserForAppTokenData(scope: TokenWorkspaceScope, userId: string) {
  return inWorkspace(APP_AUTH_TABLES, APP_AUTH_REASON, scope, async () => await repositories.users.findById(userId));
}

/** Relocated from auth/core/logins/appAuthenticator.ts. The token user's org member loads in its user's workspace. */
export function findOrgMemberForAppTokenData(scope: TokenWorkspaceScope, orgMemberId: string) {
  return inWorkspace(APP_AUTH_TABLES, APP_AUTH_REASON, scope, async () => await repositories.orgMembers.findById(orgMemberId));
}

// ─── controllers/callAdminController.ts + framework/api.ts ─────────────────────

/**
 * Relocated from framework/api.ts. A typed route declared `workspaceScoped`: the whole handler
 * acts FOR the workspace (admin sweeps, group and call administration), so the route's contract
 * key names the reason. The calls admin panel (callAdminController) is mounted this way.
 */
export function typedRouteWorkspaceScope(contractKey: string): RequestHandler {
  return inWorkspaceRoute(`typed route ${contractKey} declared workspaceScoped`);
}

/**
 * A `guest` route's later steps (transform-request, the handler, the answer step) in its call's
 * workspace: a guest has no user, so this is the scope its encryption calls are made in. The call is
 * the one the path's `:externalId` names, as the lobby's access check reads it. Every guest route is
 * a call lobby route.
 */
export function typedRouteGuestCallWorkspace(contractKey: string): RequestHandler {
  return (req, _res, next) => {
    void (async () => {
      const externalId = typeof req.params.externalId === 'string' ? req.params.externalId : undefined;
      const workspaceId = externalId ? await resolveWorkspaceIdFromModel(db, 'call', { externalId }).catch(() => null) : null;
      if (!workspaceId) return next();
      await asService(['Call'], `typed guest route ${contractKey}: in the call's workspace`, 'call-lobby', workspaceId, async () => next());
    })().catch(next);
  };
}

// ─── auth/core/logins/auth.ts ────────────────────────────────────────────────────────

/** Relocated from auth/core/logins/auth.ts. The verified token's user and org member, scoped to the token's workspace. */
export function loadTokenUserAndOrgMemberData(userId: string, workspaceId: string, memberId: string) {
  return inWorkspace(
    ['User', 'OrgMember'],
    'auth: load the token\'s user and org member, scoped to the token\'s workspace',
    { userId, workspaceId },
    async () => await Promise.all([
      db.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          role: true,
          email: true,
          name: true,
          displayName: true,
          status: true,
          leftAt: true,
          workspaceId: true,
          orgMemberId: true,
          providerUserId: true,
          authProvider: true,
        },
      }),
      db.orgMember.findUnique({
        where: { memberId },
        select: { role: true, leftAt: true },
      }),
    ]),
  );
}
