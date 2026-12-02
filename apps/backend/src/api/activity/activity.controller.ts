import { api } from '@xyne/shared';
import type { ActivityLogEntry } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import { activityService } from '@/services/activity/activityService';
import { authSessionService } from '@/services/authSessionService';
import { resolveModule } from '@/services/hyperAnalytics/moduleRoutes';
import { sudoQueryService } from '@/services/hyperAnalytics/sudoQueryService';
import { logger } from '@/utils/logger';

/** The activity log (ActivityController before): no req/res, same answers. */

/**
 * POST /activity/log: enriches the payload with server-side data (the platform of the auth
 * session), logs it to stdout as JSON, and tracks whitelisted module opens. Identity comes from
 * the session, never from the body.
 */
export const logActivity = controller(api.activity.log, async (input) => {
  try {
    if (!input.user?.id) throw new ContractError(401, { success: false, error: 'Unauthorized' });
    const validated = { ...input.body, userId: input.user.id, userEmail: input.user.email ?? '' };
    // Platform of the device this sign-in belongs to (web | electron | android | ios)
    let platform: string | undefined;
    const sessionId = input.user.sid;
    if (sessionId) {
      try {
        const session = await authSessionService.findById(sessionId);
        platform = session?.platform;
      } catch (err) {
        logger.warn('Failed to fetch platform from session', { error: err });
      }
    }
    const logEntry: ActivityLogEntry = {
      ...validated,
      ...(platform && { platform }),
      serverTimestamp: new Date().toISOString(),
      severity: 'INFO',
    };
    logger.info('Activity logged', { eventType: 'activity', ...logEntry });
    if (validated.triggerEvent === 'page_change') {
      try {
        // page arrives workspace-prefixed (`/${workspaceId}${path}`). Only whitelisted modules
        // are tracked, so no record id is ever sent.
        const resolved = resolveModule(validated.page);
        if (resolved) {
          sudoQueryService.identify({ id: validated.userId, email: validated.userEmail });
          sudoQueryService.track('module_open', {
            userId: validated.userId,
            module: resolved.module,
            workspaceId: resolved.workspaceId,
            ...(platform && { platform }),
          });
        }
      } catch (err) {
        logger.debug('[ModuleMetrics] track failed (non-blocking)', { error: err });
      }
    }
    return { success: true as const };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    // Unexpected error (logging failure, etc.)
    logger.error('Unexpected error in activity logging', {
      eventType: 'activity_error',
      error,
      stack: error instanceof Error ? error.stack : undefined,
    });
    throw new ContractError(500, { success: false, error: 'Internal server error' });
  }
});

/** GET /activity/workspace-counts: by the org member, so every workspace of the person. */
export const workspaceActivityCounts = controller(api.activity.workspaceCounts, async (input) => {
  const memberId = input.user?.memberId;
  if (!memberId) throw new ContractError(401, { error: 'Unauthorized' });
  try {
    return { counts: await activityService.getWorkspaceActivityCounts(memberId) };
  } catch (error) {
    logger.error('Failed to get workspace activity counts:', error);
    throw new ContractError(500, { error: 'Internal server error' });
  }
});
