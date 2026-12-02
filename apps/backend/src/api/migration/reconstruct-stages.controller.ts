import { api } from '@xyne/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { ContractError, controller, stream } from '@/framework/api';
import { stageReconstructionService } from '@/services/stageReconstructionService';
import { logger } from '@/utils/logger';

/** One server-sent event. */
function writeFrame(res: Response, frame: unknown): void {
  res.write(`data: ${JSON.stringify(frame)}\n\n`);
  const flush = (res as Response & { flush?: () => void }).flush;
  if (typeof flush === 'function') flush.call(res);
}

/**
 * POST /migration/admin/reconstruct-stages (StageReconstructionController before): rebuilds the
 * stage and status of a channel's migrated tickets, streaming the run as server-sent events, the
 * same frames as before. TICKETS admin access and workspace scope come from its group (routes.ts).
 */
export const reconstructStages = controller(
  api.migration.admin.reconstructStages,
  {
    invalidRequest: (issues) => new ContractError(400, { error: 'Invalid request body', details: new z.ZodError(issues).flatten() }),
  },
  async ({ body, user }) => {
    const actorUserId = user?.id;
    if (!actorUserId) throw new ContractError(401, { error: 'Authenticated user required' });

    return stream(async (res) => {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.setHeader('Content-Encoding', 'none');
      res.socket?.setNoDelay(true);
      res.flushHeaders();

      const pingInterval = setInterval(() => {
        if (!res.writableEnded) writeFrame(res, { type: 'ping' });
      }, 20_000);

      try {
        const events = stageReconstructionService.reconstruct({
          channelId: body.channelId,
          dryRun: body.dryRun,
          ticketIds: body.ticketIds,
          actorUserId,
        });
        for await (const event of events) {
          if (res.writableEnded) break;
          writeFrame(res, event);
        }
        writeFrame(res, { type: 'end' });
        res.end();
      } catch (error) {
        logger.error('[StageReconstruction] Request failed', error);
        if (!res.writableEnded) {
          writeFrame(res, { type: 'error', error: 'Failed to reconstruct ticket stages' });
          res.end();
        }
      } finally {
        clearInterval(pingInterval);
      }
    });
  },
);
