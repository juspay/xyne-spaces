import { timingSafeEqual } from 'crypto';
import { config } from '@/config/env';
import { type AccessCheck, ContractError } from '@/framework/api';
import { logger } from '@/utils/logger';

/**
 * API-support CSAT: an external system posts ratings for the tickets it owns with the shared
 * `X-Api-Key` (API_SUPPORT_CSAT_API_KEY) instead of the per-ticket email token. Compared in
 * constant time. 500 when the server has no key configured, 401 for a missing or wrong key.
 */
export function apiSupportCsatKey(): AccessCheck<void> {
  return async ({ headers, route }) => {
    const header = headers['x-api-key'];
    const apiKey = Array.isArray(header) ? header[0] : header;
    if (!config.apiSupportCsatApiKey) {
      logger.error('API_SUPPORT_CSAT_API_KEY not configured on server');
      throw new ContractError(500, { error: 'Server misconfiguration' });
    }
    if (!apiKey) throw new ContractError(401, { error: 'Missing API key' });

    const serverKeyBuf = Buffer.from(config.apiSupportCsatApiKey, 'utf8');
    const clientKeyBuf = Buffer.from(apiKey, 'utf8');
    if (serverKeyBuf.length !== clientKeyBuf.length || !timingSafeEqual(serverKeyBuf, clientKeyBuf)) {
      logger.warn('Invalid API key in external CSAT request', { path: route.path, method: route.method });
      throw new ContractError(401, { error: 'Invalid API key' });
    }
  };
}
