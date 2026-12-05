import { config } from '@/config/env';
import { db } from '@/database/client';
import { logger } from '@/utils/logger';
import { convertMarkdownToBlockNote } from '@/services/canvasService';
import { GENERATING_TEXT, paragraphBlocks } from '@/services/deskThreadCanvasService';
import { readCanvasContent, writeCanvasContent } from '@/utils/canvasContentWriter';

/** Still the seeded placeholder (or never seeded): nothing a run wrote or a person edited. */
const isUnfilled = (blocks: unknown[]): boolean =>
  blocks.length === 0 || JSON.stringify(blocks).includes(GENERATING_TEXT);

/**
 * The fate of a dispatched canvas generation (POST /api/internal/desk-canvas/callback/:canvasId,
 * api/internal/s2s.controller.ts). claw-auth writes the result or the failure notice itself
 * (it holds the key) and sends only `{ status, error? }` here.
 * until DESK_CANVAS_CALLBACK_VIA_CLAW_AUTH is on, claw posts `{ status, result?, error? }`
 * here and the backend writes it, as before. Claw always gets a 200: a retry would fail the same way.
 */
export async function handleDeskThreadCanvasCallback(
  params: { canvasId: string },
  body: unknown
): Promise<{ success: true; persisted: boolean }> {
  const { canvasId } = params;
  const payload = (body ?? {}) as Record<string, unknown>;
  const status = typeof payload['status'] === 'string' ? payload['status'] : undefined;
  const error = typeof payload['error'] === 'string' ? payload['error'] : undefined;
  logger.info('[DeskThreadCanvas] callback received', { canvasId, status, failed: Boolean(error) });
  if (config.xyneClaw.deskCanvasCallbackViaClawAuth) {
    return { success: true, persisted: false };
  }

  try {
    const canvas = await db.canvas.findUnique({ where: { id: canvasId }, select: { id: true, content: true, isCollaborative: true } });
    if (!canvas) {
      return { success: true, persisted: false };
    }
    // A keyed canvas cannot be read here; claw sends one terminal callback per run.
    const existing = await readCanvasContent({ ...canvas, isCollaborative: true }, { strict: true });
    if (!existing.encrypted && !isUnfilled(existing.blocks)) {
      return { success: true, persisted: false };
    }
    const failed = (status !== undefined && status !== 'completed') || Boolean(error);
    const result = payload['result'];
    const markdown = !failed && typeof result === 'string' ? result.trim() : '';
    const blocks = markdown ? await convertMarkdownToBlockNote(markdown) : [];
    const reason = error ?? (failed ? `Agent run ${status}` : 'The agent returned no canvas content');
    const persisted = blocks.length > 0 && Boolean(await writeCanvasContent(canvasId, blocks, { markdown }));
    if (!persisted) {
      await writeCanvasContent(canvasId, paragraphBlocks(`Couldn't generate this canvas from the ticket thread: ${blocks.length > 0 ? 'Unexpected persistence failure' : reason}`));
    }
    return { success: true, persisted };
  } catch (err) {
    logger.warn('[DeskThreadCanvas] callback failed', { canvasId, status, error: err });
    return { success: true, persisted: false };
  }
}
