import { api } from '@xyne/shared';
import { watchRenewalQueue } from '@/pubsub';
import { ContractError, controller } from '@/framework/api';
import { legacyRequireAdmin } from '@/framework/dashboardAccess';
import { logger } from '@/utils/logger';

export class GmailWatchRenewalController {
  /**
   * @route POST /api/admin/gmail-watch-renewal
   * @desc Manually trigger a Gmail watch renewal run outside of its cron schedule.
   * Access: `authMiddleware.requireAdmin` as it was (legacyRequireAdmin: role exactly 'admin').
   */
  static trigger = controller(
    api.admin.gmailWatchRenewal.trigger,
    { checks: { requireAdmin: legacyRequireAdmin() }, workspaceScoped: true },
    async (_input, reply) => {
      try {
        await watchRenewalQueue.triggerRenewalNow('gmail');
        reply.status(202);
        return {
          success: true as const,
          message: 'Gmail watch renewal triggered',
          timestamp: new Date().toISOString(),
        };
      } catch (error) {
        logger.error('[GmailWatchRenewalController] Failed to trigger renewal', error);
        throw new ContractError(500, {
          success: false,
          error: 'Failed to trigger Gmail watch renewal',
          message: error instanceof Error ? error.message : 'Unknown error',
          timestamp: new Date().toISOString(),
        });
      }
    },
  );
}
