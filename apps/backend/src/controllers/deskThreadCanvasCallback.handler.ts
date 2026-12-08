import { logger } from '@/utils/logger';

/**
 * The fate of a dispatched canvas generation (POST /api/internal/desk-canvas/callback/:canvasId,
 * api/internal/s2s.controller.ts). claw-auth writes the result or the failure notice itself
 * (it holds the key) and sends only `{ status, error? }` here.
 */
export async function handleDeskThreadCanvasCallback(
  params: { canvasId: string },
  body: unknown
): Promise<{ success: true; persisted: boolean }> {
  const payload = (body ?? {}) as Record<string, unknown>;
  const status = typeof payload['status'] === 'string' ? payload['status'] : undefined;
  const error = typeof payload['error'] === 'string' ? payload['error'] : undefined;
  logger.info('[DeskThreadCanvas] callback received', { canvasId: params.canvasId, status, failed: Boolean(error) });
  return { success: true, persisted: false };
}
