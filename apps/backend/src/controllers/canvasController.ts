// import { Request, Response } from 'express';
// import { MessageAttachmentRepository } from '../database/repositories/messageAttachmentRepository.js';
import { logger } from '../utils/logger';
import { canvasAuthService } from '../services/canvasAuthService.js';
import { DatabaseClient } from '@/database/client';
import { ContractError, controller } from '@/framework/api';
import { api, type UnreadableString } from '@xyne/spec';
// import { createCanvasFromMarkdown, uploadCanvasFile } from '@/api/canvas/canvas.controller';
import { readCanvasContent, withCanvasWriteLock, writeCanvasContent } from '@/utils/canvasContentWriter';
import { canvasContentRev, checkCanvasContentWrite, isCanvasContentKeyed, isCanvasMigrating } from '@xyne/shared/zero/mutators';
import { isEncryptedBlob, type CanvasBlob } from '@xyne/shared/crypto/canvasBlob';
import { getEncryptionProvider } from '@/services/encryption';
import { ysweetGetAsUpdate, ysweetUpdateDoc } from '@/utils/ysweetUtils';
import { isCanvasRevConflict, writeCanvasEdit } from '@/bypassAcl/ysweetServices';
import {
  convertMarkdownToBlockNote,
  convertBlockNoteToMarkdown,
  getCanvasUrl,
  getCanvasById,
} from '../services/canvasService.js';

/** The backend never decrypts: a keyed canvas goes to a caller with a transit key, as its blob and key. */
const CANVAS_ENCRYPTED = {
  error: 'Canvas content is encrypted: read it with a session that registered a transit key',
  code: 'CANVAS_ENCRYPTED',
};
const CANVAS_MIGRATING = { error: 'The canvas is being encrypted; try again shortly', code: 'CANVAS_MIGRATING' };

// DISABLED: route removed (/api/canvas/create, /api/canvas/upload); kept for reference. Re-enable by uncommenting.
// export class CanvasController {
//   private messageAttachmentRepository: MessageAttachmentRepository;
//
//   constructor(messageAttachmentRepository: MessageAttachmentRepository) {
//     this.messageAttachmentRepository = messageAttachmentRepository;
//   }
//
//   /**
//    * POST /api/canvas/claw/create (Claw: app or user login) and the SDK's canvas create: the typed
//    * session route's step (createCanvasFromMarkdown), answered on Express.
//    */
//   createCanvas = async (req: Request, res: Response): Promise<void> => {
//     try {
//       res.status(201).json(await createCanvasFromMarkdown(req.user, req.body));
//     } catch (error) {
//       if (!(error instanceof ContractError)) throw error;
//       res.status(error.status).json(error.body);
//     }
//   };
//
//   /**
//    * The SDK's canvas upload (Express): the typed POST /canvas/upload's step (uploadCanvasFile),
//    * answered on Express.
//    */
//   uploadFile = async (req: Request, res: Response): Promise<void> => {
//     try {
//       res.status(200).json(await uploadCanvasFile(req.user, req.body ?? {}, req.file, this.messageAttachmentRepository));
//     } catch (error) {
//       if (!(error instanceof ContractError)) throw error;
//       res.status(error.status).json(error.body);
//     }
//   };
//
// }

/**
 * GET /canvas/:canvasId/markdown (and the SDK's GET /canvases/:canvasId/markdown, through the
 * typed route): readCanvasAs. A typed route, so the sealed title is opened at the answer.
 */
export const canvasMarkdownRead = controller(api.canvas.markdown, async ({ params, user, transitCaller }) => {
  // the session token the login verified: the cookie, or on the SDK API a Bearer header.
  const answer = await readCanvasAs(user, params.canvasId, transitCaller.authToken);
  if (answer.status !== 200) throw new ContractError(answer.status, answer.body);
  return answer.body;
});

/** PATCH /canvas/:canvasId/markdown (and the SDK's PATCH): updateCanvasAs. */
export const canvasMarkdownUpdate = controller(api.canvas.updateMarkdown, async ({ params, body, user }) => {
  const answer = await updateCanvasAs(user, params.canvasId, body);
  if (answer.status !== 200) throw new ContractError(answer.status, answer.body);
  return answer.body;
});

/** A canvas read or update's answer: the canvas (200), or a refusal's status and error. */
export type CanvasAnswer<T> = { status: 200; body: T } | { status: 400 | 403 | 404 | 409 | 500 | 503; body: { error: string; code?: string } };

/** A keyed canvas for a transit session: the SDK opens `canvasContentKey` and the blob (JSON when read live) itself. */
type SealedCanvas = { id: string; title: UnreadableString; url: string; content: CanvasBlob | string; rev?: number; canvasContentKey: string };

/** Who acts on the canvas: the session user, or the internal route's `x-user-id`. */
type CanvasActor = { id?: string; workspaceId?: string } | undefined;

/**
 * A canvas's content as Markdown, when `user` can view it: the answer the SDK's
 * GET /canvases/:canvasId/markdown and the internal GET /api/internal/canvas/view/:canvasId give.
 */
type PlainCanvas = { id: string; title: UnreadableString; markdown: string; url: string };
// with no transit token (the internal route) the answer is never a SealedCanvas.
export async function readCanvasAs(user: CanvasActor, canvasId: string | undefined): Promise<CanvasAnswer<PlainCanvas>>;
export async function readCanvasAs(user: CanvasActor, canvasId: string | undefined, authToken: string | undefined): Promise<CanvasAnswer<PlainCanvas | SealedCanvas>>;
export async function readCanvasAs(
  user: CanvasActor,
  canvasId: string | undefined,
  authToken?: string,
): Promise<CanvasAnswer<PlainCanvas | SealedCanvas>> {
  try {
    const userId = user?.id;
    if (!userId) {
      return { status: 403, body: { error: 'Unauthorized' } };
    }

    if (!canvasId) {
      return { status: 400, body: { error: 'canvasId is required' } };
    }

    const canvas = await getCanvasById(canvasId);
    if (!canvas) {
      return { status: 404, body: { error: 'Canvas not found' } };
    }

    // Check read permission
    try {
      await canvasAuthService.requireViewAccess(canvas.id, userId);
    } catch (error) {
      logger.warn(`[CANVAS-READ] Permission denied for user ${userId} on canvas ${canvas.id}`);
      return { status: 403, body: { error: 'Permission denied' } };
    }

    if (isCanvasMigrating(canvas.content)) return { status: 409, body: CANVAS_MIGRATING };
    const content = await readCanvasContent(canvas, { forReader: true });
    if (content.encrypted && authToken) {
      const { wrappedKey } = await getEncryptionProvider().openCanvasContentKey({ workspaceId: canvas.workspaceId, canvasId: canvas.id, create: false, authToken });
      if (!wrappedKey) return { status: 409, body: CANVAS_ENCRYPTED };
      return {
        status: 200,
        body: { id: canvas.id, title: canvas.title, url: getCanvasUrl(canvas.id, user?.workspaceId), content: content.blob, rev: content.rev, canvasContentKey: wrappedKey },
      };
    }
    if (content.encrypted || isCanvasContentKeyed(canvas)) {
      return { status: 409, body: CANVAS_ENCRYPTED };
    }
    const markdown = content.blocks.length > 0 ? await convertBlockNoteToMarkdown(content.blocks) : '';

    return {
      status: 200,
      body: {
        id: canvas.id,
        title: canvas.title,
        markdown,
        url: getCanvasUrl(canvas.id, user?.workspaceId),
      },
    };
  } catch (error) {
    logger.error('[CANVAS-READ] Error:', error);
    if ((error as { body?: { code?: unknown } }).body?.code === 'TRANSIT_KEY_REQUIRED') {
      return { status: 503, body: { error: 'Canvas key unavailable: register a transit key', code: 'TRANSIT_KEY_REQUIRED' } };
    }
    return { status: 500, body: { error: 'Failed to read canvas' } };
  }
}

/**
 * Replaces a canvas's content with `body.markdown`, when `user` can edit it: the answer the SDK's
 * PATCH /canvases/:canvasId/markdown and the internal PATCH /api/internal/canvas/view/:canvasId give.
 */
export async function updateCanvasAs(user: CanvasActor, canvasId: string | undefined, body: unknown): Promise<CanvasAnswer<{ id: string; title: UnreadableString; url: string }>> {
  try {
    const userId = user?.id;
    if (!userId) {
      return { status: 403, body: { error: 'Unauthorized' } };
    }

    const { markdown, content, baseRev } = body as { markdown?: unknown; content?: unknown; baseRev?: unknown };

    if (!canvasId) {
      return { status: 400, body: { error: 'canvasId is required' } };
    }

    const sealed = isEncryptedBlob(content) && typeof content.data === 'string' && Number.isInteger(baseRev);
    if (!sealed && (!markdown || typeof markdown !== 'string')) {
      return { status: 400, body: { error: 'markdown content, or a sealed content with its baseRev, is required' } };
    }

    const canvas = await getCanvasById(canvasId);
    if (!canvas) {
      return { status: 404, body: { error: 'Canvas not found' } };
    }

    // Check edit permission
    try {
      await canvasAuthService.requireEditAccess(canvas.id, userId);
    } catch (error) {
      logger.warn(`[CANVAS-UPDATE] Permission denied for user ${userId} on canvas ${canvas.id}`);
      return { status: 403, body: { error: 'Permission denied' } };
    }
    if (isCanvasMigrating(canvas.content)) return { status: 409, body: CANVAS_MIGRATING };

    if (sealed) return await withCanvasWriteLock(canvas.id, async () => {
      // the row as it stands under the lock: another server write may have just landed.
      const current = (await getCanvasById(canvas.id)) ?? canvas;
      if (!isCanvasContentKeyed(current)) return { status: 400, body: { error: 'This canvas has no key: send markdown' } };
      const blob: CanvasBlob = { _enc: 'v1', data: content.data };
      let stored;
      try {
        stored = checkCanvasContentWrite(current, blob, baseRev as number);
      } catch (error) {
        return { status: 409, body: { error: (error as Error).message, code: 'CANVAS_REV_CONFLICT' } };
      }
      // the markdown goes into the live doc here; if that fails it stays a markdown reply that the next
      // editor or claw-auth applies.
      try {
        const doc = Buffer.from(await ysweetGetAsUpdate(canvas.id)).toString('base64');
        const { update } = await getEncryptionProvider().composeCanvas({
          workspaceId: canvas.workspaceId,
          canvasId: canvas.id,
          template: 'canvasSealedMarkdown',
          inputs: { content: blob, doc },
        });
        await ysweetUpdateDoc(canvas.id, update);
      } catch (error) {
        logger.warn(`[CANVAS-UPDATE] Canvas ${canvas.id} not pushed to Y-Sweet; stored as a markdown reply`, error);
        stored = { ...(stored as CanvasBlob), apply: 'markdown' as const };
      }
      const now = new Date();
      await writeCanvasEdit(canvas.id, stored, canvasContentRev(current.content), { lastEditedBy: userId, lastEditedAt: now, updatedAt: now });
      return { status: 200, body: { id: canvas.id, title: canvas.title, url: getCanvasUrl(canvas.id, user?.workspaceId) } };
    });
    if (typeof markdown !== 'string') return { status: 400, body: { error: 'markdown content is required' } };

    // The markdown cannot carry a whiteboard's drawing, only its id, so the
    // current document is what the write restores it from. A read that fails
    // must stop the write: taken as an empty canvas it would restore nothing,
    // and the drawing would be gone for good behind a warning in a log.
    let existing;
    try {
      existing = await readCanvasContent(canvas, { strict: true });
    } catch (error) {
      logger.error(
        `[CANVAS-UPDATE] Could not read canvas ${canvas.id} before writing to it`,
        error
      );
      return { status: 503, body: { error: 'Could not read the canvas to update it. Please try again.' } };
    }
    if (existing.encrypted || isCanvasContentKeyed(canvas)) {
      return { status: 409, body: CANVAS_ENCRYPTED };
    }
    const blocks = await convertMarkdownToBlockNote(markdown, existing.blocks);

    if (!(await writeCanvasContent(canvas.id, blocks))) {
      logger.warn(`[CANVAS-UPDATE] Content write failed for canvas ${canvas.id}`);
    }

    // Update DB timestamp
    const prisma = DatabaseClient.getInstance();
    await prisma.canvas.update({
      where: { id: canvas.id },
      data: {
        lastEditedBy: userId,
        lastEditedAt: new Date(),
        updatedAt: new Date(),
      },
    });

    return {
      status: 200,
      body: {
        id: canvas.id,
        title: canvas.title,
        url: getCanvasUrl(canvas.id, user?.workspaceId),
      },
    };
  } catch (error) {
    if (isCanvasRevConflict(error)) return { status: 409, body: { error: (error as Error).message, code: 'CANVAS_REV_CONFLICT' } };
    logger.error('[CANVAS-UPDATE] Error:', error);
    return { status: 500, body: { error: 'Failed to update canvas' } };
  }
}
