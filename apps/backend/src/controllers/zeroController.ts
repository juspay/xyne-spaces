import { Response, type Request } from 'express';
import { handleQueriesZqlToSql } from '../zero/server.js';
import { logger } from '@/utils/logger';

// The push and query endpoints (and their fallbacks) are typed routes (api/zero/zero.controller.ts).

export const handleQueryZqlToSql = async (req: Request, res: Response): Promise<void> => {
  try {
    // Convert Express request to Web API Request
    const url = `${req.protocol}://${req.get('host')}${req.originalUrl}`;
    const headers = new Headers();

    Object.entries(req.headers).forEach(([key, value]) => {
      if (typeof value === 'string') {
        headers.set(key, value);
      } else if (Array.isArray(value)) {
        headers.set(key, value.join(', '));
      }
    });

    // Add token from workspace-specific cookie to Authorization header
    const workspaceId = req.cookies?.xyne_last_workspace;
    if (workspaceId && req.cookies?.[`xyne_ws_${workspaceId}_token`]) {
      headers.set('authorization', `Bearer ${req.cookies[`xyne_ws_${workspaceId}_token`]}`);
    }

    const webRequest = new Request(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(req.body),
    });

    const result = await handleQueriesZqlToSql(webRequest);

    res.json(result);
  } catch (error) {
    logger.error('ZQL-to-SQL query error', error);
    res.status(500).json({
      error: 'Internal server error',
      message: error instanceof Error ? error.message : 'Unknown error'
    });
  }
};
