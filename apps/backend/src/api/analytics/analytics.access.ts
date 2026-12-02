import { AccessType } from '@xyne/shared';
import { analyticsWorkspace, resourceAccess } from '@/framework/dashboardAccess';

/**
 * Both analytics APIs (/analytics, /analytics-query): a workspace, and ANALYTICS admin. Only
 * workspace admins and owners hold that by role; guests hold no ANALYTICS access.
 */
export const analyticsAdmin = { workspace: analyticsWorkspace(), analytics: resourceAccess('ANALYTICS', AccessType.ADMIN) };
