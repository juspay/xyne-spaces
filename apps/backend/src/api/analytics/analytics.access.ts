import { AccessType } from '@xyne/shared';
import { analyticsWorkspace, resourceAccess, routeAcl } from '@/framework/dashboardAccess';

/**
 * Both analytics APIs (/analytics, /analytics-query): a workspace, and ANALYTICS admin. Only
 * workspace admins and owners hold that by role; guests hold no ANALYTICS access.
 */
export const analyticsAdmin = { workspace: analyticsWorkspace(), analytics: resourceAccess('ANALYTICS', AccessType.ADMIN) };

/** Every /analytics route: ANALYTICS admin in a workspace, and the route ACL (/analytics maps to the ANALYTICS resource). */
export const analyticsChecks = { ...analyticsAdmin, acl: routeAcl() };
