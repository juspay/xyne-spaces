import type { Request } from 'express';
import { AppPermissionStatus, AppPermissionType } from '@xyne/shared';
import { db } from '@/database/client';
import { toScope } from '@/database/repositories/appPermissionRepository';
import type { AppPrincipal, AppSubject } from '@/database/tenant/context';
import { SYSTEM_APPS, SYSTEM_APP_SCOPE, type SystemAppName } from '@/apps/system/systemApps';
import { asSystem } from './base';
import { getUserIdentityData } from './userServices';

/** The system app is not seeded or installed in the workspace, or its user cannot act there. */
export class SystemAppUnavailableError extends Error {
  constructor(app: SystemAppName, workspaceId: string, reason: string) {
    super(`System app "${app}" unavailable in workspace ${workspaceId}: ${reason}`);
    this.name = 'SystemAppUnavailableError';
  }
}

type SystemAppInstall = { appId: string; installedAppId: string; appUserId: string; permissions: string[] };

/**
 * Finds the system app's install in the workspace: its user (the bot user, by email), the install
 * of the SYSTEM-scoped app with that name, and the install's effective scopes (APPROVED +
 * PENDINGDELETE, as the app-token authenticator reads them).
 *
 * Runs as system: it is the lookup that builds the app's context, so none exists yet. Every query
 * is keyed by the workspace.
 */
function findSystemAppInstall(app: SystemAppName, workspaceId: string): Promise<SystemAppInstall | null> {
  return asSystem(
    ['User', 'InstalledApps', 'Apps', 'InstalledAppPermission', 'AvailableAppPermission'],
    "runAsApp: resolve a system app's install and scopes before its context exists; keyed by workspace",
    async () => {
      const user = await db.user.findUnique({
        where: { email_workspaceId: { email: SYSTEM_APPS[app].botEmail, workspaceId } },
        select: { id: true },
      });
      if (!user) return null;
      const install = await db.installedApps.findFirst({
        where: { workspaceId, userId: user.id, app: { name: app, scope: SYSTEM_APP_SCOPE } },
        select: { id: true, appId: true },
      });
      if (!install) return null;
      const rows = await db.installedAppPermission.findMany({
        where: {
          installedAppId: install.id,
          status: { in: [AppPermissionStatus.APPROVED, AppPermissionStatus.PENDINGDELETE] },
        },
        select: { permission: { select: { name: true, type: true } } },
      });
      return {
        appId: install.appId,
        installedAppId: install.id,
        appUserId: user.id,
        permissions: rows.map((r) => toScope(r.permission.name, r.permission.type as AppPermissionType)),
      };
    },
  );
}

/**
 * The request a system app's run executes under (pass to runInRequestContext, through
 * apps/system/runAsApp.ts): the app's user, as an HTTP request carries it, plus the `auth` the
 * app-token authenticator sets, marked `system` and carrying the run's subject.
 *
 * Throws SystemAppUnavailableError when the app is not installed in the workspace or its user
 * cannot act there (inactive, no org membership).
 */
export async function systemAppRequest(opts: {
  app: SystemAppName;
  workspaceId: string;
  subject: AppSubject;
}): Promise<{ req: Request; appUserId: string }> {
  const install = await findSystemAppInstall(opts.app, opts.workspaceId);
  if (!install) throw new SystemAppUnavailableError(opts.app, opts.workspaceId, 'not installed');
  const identity = await getUserIdentityData(install.appUserId, opts.workspaceId);
  if (!identity) throw new SystemAppUnavailableError(opts.app, opts.workspaceId, 'app user cannot act');

  const auth: AppPrincipal = {
    appId: install.appId,
    installedAppId: install.installedAppId,
    permissions: install.permissions,
    system: true,
    subject: opts.subject,
  };
  // Shaped like identityRequest (userServices.ts) plus `auth`.
  const req = { user: identity, auth, originalUrl: '', method: 'JOB', headers: {} } as unknown as Request;
  return { req, appUserId: install.appUserId };
}
