import { keysMatch } from '@/auth/core/verify';
import { Request, Response, NextFunction } from 'express';
import { config } from '@/config/env';
import { adoptScopeToken } from '@/auth/core/s2s/adoptScopeToken';
import { type AccessCheck, ContractError } from '@/framework/api';
import { logger } from '@/utils/logger';

/**
 * Service-to-service key validation middleware.
 * Checks the x-s2s-key header against INTERNAL_S2S_KEY env var.
 * Used to protect endpoints that should only be callable by internal
 * services (e.g. xyne-claw MCP tools).
 */
export const validateS2SKey = (req: Request, res: Response, next: NextFunction): void => {
  const s2sKey = config.internalS2sKey;
  const provided = req.headers['x-s2s-key'];
  if (!s2sKey || typeof provided !== 'string' || !keysMatch(s2sKey, provided)) {
    res.status(401).json({ error: 'Invalid or missing S2S key' });
    return;
  }
  // An internal caller passes on the scope token of the work it is doing.
  adoptScopeToken(req, res, next);
};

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

    if (!keysMatch(config.apiSupportCsatApiKey, apiKey)) {
      logger.warn('Invalid API key in external CSAT request', { path: route.path, method: route.method });
      throw new ContractError(401, { error: 'Invalid API key' });
    }
  };
}
