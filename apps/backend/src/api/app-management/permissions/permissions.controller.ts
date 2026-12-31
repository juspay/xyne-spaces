import { xyneApps } from '@/api/app-management/xyne-apps.access';
import { AccessType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { repositories } from '@/database/repositories';
import { ContractError, controller } from '@/framework/api';
import { permissionsFailure, systemAppRefused } from '../dashboard.helpers';
import { isSystemApp } from '@/apps/system/systemApps';
import { SYSTEM_SCOPE_PREFIX } from '@/database/acl/app-principal';

/** GET /app-management/permissions: everything in the registry an app can be granted (no system scopes). */
export const listAvailablePermissions = controller(api.appManagement.permissions.list, async () => {
  try {
    const all = await repositories.appPermissions.findAll();
    return { permissions: all.filter((p) => !p.name.startsWith(SYSTEM_SCOPE_PREFIX)) };
  } catch {
    throw new ContractError(500, { error: 'Internal server error' });
  }
});

/** GET /app-management/permissions/:appId: the app TEMPLATE permissions. */
export const getAppPermissions = controller(api.appManagement.permissions.get, { checks: xyneApps(AccessType.READ) }, async (input) => {
  try {
    const permissions = await repositories.appPermissions.getAppPermissions(input.params.appId);
    if (permissions.length === 0) {
      throw new ContractError(403, {
        error: 'no_permissions',
        message: 'No permissions have been granted to this app.',
        permissions,
        permissionsPending: false,
        statuses: [],
      });
    }
    return { permissions, permissionsPending: false as const, statuses: [] as { scope: string; status: string }[] };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    throw new ContractError(500, { error: 'Internal server error' });
  }
});

/** POST /app-management/permissions/:appId: replace the TEMPLATE permissions (creator only); bumps the version. */
export const setAppPermissions = controller(api.appManagement.permissions.set, { checks: xyneApps(AccessType.WRITE) }, async (input) => {
  try {
    const { appId } = input.params;
    const app = await repositories.apps.findById(appId);
    if (!app) throw new ContractError(404, { error: 'App not found', code: 'APP_NOT_FOUND' });
    if (isSystemApp(app)) throw systemAppRefused();
    // Only the creator may edit the template (matches the apps.update mutator ACL).
    if (app.createdBy !== input.user?.id) {
      throw new ContractError(403, { error: 'Only the app creator can modify this app', code: 'FORBIDDEN' });
    }
    await repositories.appPermissions.setAppPermissions(appId, input.body.permissions);
    // Template permissions changed: bump the version so installs surface the Update prompt.
    await repositories.apps.bumpVersion(appId);
    return { ok: true as const };
  } catch (error) {
    throw permissionsFailure(error);
  }
});