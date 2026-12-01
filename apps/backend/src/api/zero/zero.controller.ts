import { api } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import { redisService } from '@/services/redisService';
import { websocketService } from '@/services/websocketService';
import { logger } from '@/utils/logger';
import { legacyRequireAdmin } from '@/framework/dashboardAccess';

/** Zero's fallback switch (zeroController before). The push and query endpoints stay untyped. */

function failure(error: unknown, logMessage: string): ContractError {
  logger.error(logMessage, error);
  return new ContractError(500, { error: 'Internal server error', message: 'Internal server error' });
}

/** GET /zero/fallback-config */
export const getFallbackConfig = controller(api.zero.fallbackConfig, async () => {
  try {
    return await redisService.getZeroFallbackConfig();
  } catch (error) {
    throw failure(error, 'Failed to get zero fallback config');
  }
});

/** POST /zero/fallback-config: stored, and pushed to every connected client. */
export const setFallbackConfig = controller(api.zero.fallbackConfigSet, { checks: { admin: legacyRequireAdmin() } }, async (input) => {
  try {
    const { fallbackEnabled, allowMutations, pollIntervalMs } = input.body;
    const config = { fallbackEnabled, allowMutations, pollIntervalMs: pollIntervalMs as number };
    await redisService.setZeroFallbackConfig(config);
    websocketService.broadcastZeroFallbackConfig(config);
    return { success: true as const, ...config };
  } catch (error) {
    throw failure(error, 'Failed to set zero fallback config');
  }
});
