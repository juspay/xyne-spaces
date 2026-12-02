import { api, UnreadableString } from '@xyne/shared';
import type { z } from 'zod';
import { CanvasController } from '@/controllers/canvasController';
import { MessageAttachmentRepository } from '@/database/repositories/messageAttachmentRepository';
import { ContractError, controller } from '@/framework/api';
import { logger } from '@/utils/logger';
import { unwrapForWrite } from '@/zero/unreadableTransaction';

// ─── Canvases for Claw (/canvas/claw/...) ───────────────────────────────────────
// The logic is CanvasController.createFromMarkdown, shared with the dashboard's POST /canvas/create.

const canvases = new CanvasController(new MessageAttachmentRepository());

/** A bad body: the first issue's message. */
const invalidRequest = (issues: z.core.$ZodIssue[]) =>
  new ContractError(400, { error: issues[0]?.message ?? 'Invalid request body' });

/**
 * The title as it is stored, opened at the write boundary (unwrapForWrite, canvases.title):
 * workspace-DEK ciphertext when claw's call came through the transit proxy, else plaintext.
 */
function storedTitle(title: UnreadableString): string {
  return (unwrapForWrite('canvases', { title }) as { title: string }).title;
}

/** POST /canvas/claw/create: a canvas from markdown, `title` encrypted (and echoed back encrypted). */
export const clawCreateCanvas = controller(
  api.canvas.claw.create,
  {
    invalidRequest,
    // The title is stored under the caller's workspace DEK.
    encryption: { resolveWorkspaceId: async (req) => req.user!.workspaceId },
  },
  async ({ body, user }, reply) => {
    const { title, ...rest } = body;
    const stored = title === undefined ? undefined : storedTitle(title);
    let outcome: { status: number; body: unknown };
    try {
      outcome = await canvases.createFromMarkdown(user, { ...rest, ...(stored !== undefined ? { title: stored } : {}) });
    } catch (error) {
      logger.error('[CANVAS-CREATE] Error:', error);
      throw new ContractError(500, { error: 'Failed to create canvas' });
    }
    if (outcome.status >= 400) throw new ContractError(outcome.status, outcome.body as ContractError['body']);
    reply.status(outcome.status);
    const answer = outcome.body as { id: string; url: string; visibility: 'PUBLIC' | 'PRIVATE'; channelId: string | null };
    // The title as the caller sent it, opened only as the answer goes out.
    return { ...answer, title: title as UnreadableString };
  },
);
