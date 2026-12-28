import { ContractError } from '@/framework/api';
import { db } from '@/database/client';
import { canvasAuthService } from '@/services/canvasAuthService';
import { convertMarkdownToBlockNote } from '@/services/canvasService';
import { claimDeskCanvasRun, releaseDeskCanvasRun } from '@/services/deskCanvasRunStore';
import { paragraphBlocks } from '@/services/deskThreadCanvasService';
import { withCanvasWriteLock, writeCanvasContent } from '@/utils/canvasContentWriter';
import { ysweetGetAsUpdate } from '@/utils/ysweetUtils';
import { logger } from '@/utils/logger';

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/**
 * Claw's result for a desk canvas run (POST /api/internal/desk-canvas/callback/:canvasId?runId=,
 * api/internal/s2s.controller.ts): the canvas filled with its markdown, or with the reason there is none. Dropped
 * unless it answers a run Spaces dispatched for this canvas, whose text nobody has changed since (deskCanvasRunStore).
 */
export async function handleDeskThreadCanvasCallback(
  params: { canvasId: string; runId?: string },
  body: unknown
): Promise<{ success: true; persisted: boolean }> {
  const { canvasId, runId } = params;
  const payload = (body ?? {}) as Record<string, unknown>;
  const status = text(payload['status']);
  const error = text(payload['error']);
  const failed = (!!status && status !== 'completed') || !!error;
  const markdown = failed ? '' : text(payload['result']);
  logger.info('[DeskThreadCanvas] callback received', { canvasId, status, failed });

  const canvas = await db.canvas.findUnique({ where: { id: canvasId }, select: { createdBy: true } });
  // The canvas is written for the person who asked for it.
  if (!runId || !canvas || !(await canvasAuthService.checkCanvasAccess(canvasId, canvas.createdBy)).canEdit) {
    logger.warn('[DeskThreadCanvas] callback dropped', { canvasId, hasRunId: !!runId, canvasFound: !!canvas });
    return { success: true, persisted: false };
  }

  return withCanvasWriteLock(canvasId, async () => {
    const live = await ysweetGetAsUpdate(canvasId);
    if (!(await claimDeskCanvasRun(runId, canvasId, live))) {
      logger.warn('[DeskThreadCanvas] callback dropped: no run waits for this canvas, or its text changed', { canvasId });
      return { success: true as const, persisted: false };
    }
    const blocks = markdown ? await convertMarkdownToBlockNote(markdown) : [];
    const reason = error || (failed ? `Agent run ${status}` : 'The agent returned no canvas content');
    const written = await writeCanvasContent(
      canvasId,
      blocks.length > 0 ? blocks : paragraphBlocks(`Couldn't generate this canvas from the ticket thread: ${reason}`),
      { locked: true }
    );
    if (!written) {
      await releaseDeskCanvasRun(runId, canvasId, live);
      throw new ContractError(500, { success: false, error: 'failed to write the canvas' });
    }
    return { success: true as const, persisted: true };
  });
}
