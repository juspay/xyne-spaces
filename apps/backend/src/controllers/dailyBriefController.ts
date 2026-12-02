import { Request, Response } from 'express';
import { logger } from '../utils/logger';
import { regenerateDailyBriefStream } from '../services/clawAgentService';

// The other daily brief routes are typed (src/api/daily-brief/daily-brief.controller.ts).

/** POST /api/daily-brief/regenerate — SSE: re-run + overwrite today's brief. */
export async function regenerate(req: Request, res: Response): Promise<void> {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const abort = new AbortController();
  req.on('close', () => abort.abort());
  try {
    await regenerateDailyBriefStream(req, res, userId, { signal: abort.signal });
  } catch (error) {
    logger.error('[DailyBrief] Error regenerating brief:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to regenerate daily brief' });
    } else if (!res.writableEnded) {
      res.write(`event: error\ndata: ${JSON.stringify({ message: 'Failed to regenerate daily brief' })}\n\n`);
      res.end();
    }
  }
}
