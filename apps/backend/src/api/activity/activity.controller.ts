import { api } from '@xyne/spec';
import type { ActivityLogEntry } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import { authSessionService } from '@/auth/core/sessions/authSessionService';
import { resolveModule } from '@/services/hyperAnalytics/moduleRoutes';
import { sudoQueryService } from '@/services/hyperAnalytics/sudoQueryService';
import { logger } from '@/utils/logger';

/** The activity log (ActivityController before): no req/res, same answers. */

/**
 * POST /activity/log: enriches the payload with server-side data (the platform of the auth
 * session), logs it to stdout as JSON, and tracks whitelisted module opens. Identity comes from
 * the session, never from the body.
 */
export const logActivity = controller(api.activity.log, { rateLimit: 'activityLog' }, async (input) => {
  try {
    if (!input.user?.id) throw new ContractError(401, { success: false, error: 'Unauthorized' });
    const { userEmail: _userEmail, ...body } = input.body;
    const validated = { ...body, userId: input.user.id };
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
    // page arrives workspace-prefixed (`/${workspaceId}${path}`). Only whitelisted modules are
    // logged and tracked, so no record id is ever sent.
    const resolved = resolveModule(validated.page);
    const { page: _page, previousPage: _previousPage, ...rest } = validated;
    const logEntry: Omit<ActivityLogEntry, 'page' | 'previousPage'> & { module: string | null } = {
      ...rest,
      module: resolved?.module ?? null,
      ...(platform && { platform }),
      serverTimestamp: new Date().toISOString(),
      severity: 'INFO',
    };
    logger.info('Activity logged', { eventType: 'activity', ...logEntry });
    if (validated.triggerEvent === 'page_change') {
      try {
        if (resolved) {
          sudoQueryService.identify({ id: validated.userId, email: input.user.email ?? '' });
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
