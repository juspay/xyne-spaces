import { Request, Response } from 'express';
import { MessageAttachmentRepository } from '../database/repositories/messageAttachmentRepository.js';
import { logger } from '../utils/logger';
import { canvasAuthService } from '../services/canvasAuthService.js';
import { DatabaseClient } from '@/database/client';
import { ContractError } from '@/framework/api';
import { createCanvasFromMarkdown, uploadCanvasFile } from '@/api/canvas/canvas.controller';
import { readCanvasContent, writeCanvasContent } from '../utils/canvasContentWriter.js';
import { isCanvasContentKeyed } from '@xyne/shared/zero/mutators';
import {
  convertMarkdownToBlockNote,
  convertBlockNoteToMarkdown,
  getCanvasUrl,
  getCanvasById,
} from '../services/canvasService.js';

/** Keyed canvases are read and written only by claw-auth ; the backend never decrypts. */
const CANVAS_ENCRYPTED = {
  error: 'Canvas content is encrypted: use the claw-auth canvas routes (/claw/api/v1/canvases/:id/markdown)',
  code: 'CANVAS_ENCRYPTED',
};

export class CanvasController {
  private messageAttachmentRepository: MessageAttachmentRepository;

  constructor(messageAttachmentRepository: MessageAttachmentRepository) {
    this.messageAttachmentRepository = messageAttachmentRepository;
  }

  /**
   * POST /api/canvas/claw/create (Claw: app or user login) and the SDK's canvas create: the typed
   * session route's step (createCanvasFromMarkdown), answered on Express.
   */
  createCanvas = async (req: Request, res: Response): Promise<void> => {
    try {
      res.status(201).json(await createCanvasFromMarkdown(req.user, req.body));
    } catch (error) {
      if (!(error instanceof ContractError)) throw error;
      res.status(error.status).json(error.body);
    }
  };

  /**
   * The SDK's canvas upload (Express): the typed POST /canvas/upload's step (uploadCanvasFile),
   * answered on Express.
   */
  uploadFile = async (req: Request, res: Response): Promise<void> => {
    try {
      res.status(200).json(await uploadCanvasFile(req.user, req.body ?? {}, req.file, this.messageAttachmentRepository));
    } catch (error) {
      if (!(error instanceof ContractError)) throw error;
      res.status(error.status).json(error.body);
    }
  };

  readCanvas = async (req: Request, res: Response): Promise<void> => {
    const answer = await readCanvasAs(req.user, req.params.canvasId);
    res.status(answer.status).json(answer.body);
  };

  /** PATCH a canvas's Markdown (SDK dispatcher): updateCanvasAs, answered on Express. */
  updateCanvas = async (req: Request, res: Response): Promise<void> => {
    const answer = await updateCanvasAs(req.user, req.params.canvasId, req.body);
    res.status(answer.status).json(answer.body);
  };
}

/** A canvas read or update's answer: the canvas (200), or a refusal's status and error. */
export type CanvasAnswer<T> = { status: 200; body: T } | { status: 400 | 403 | 404 | 409 | 500 | 503; body: { error: string; code?: string } };

/** Who acts on the canvas: the session user, or the internal route's `x-user-id`. */
type CanvasActor = { id?: string; workspaceId?: string } | undefined;

/**
 * A canvas's content as Markdown, when `user` can view it: the answer the SDK's
 * GET /canvases/:canvasId/markdown and the internal GET /api/internal/canvas/view/:canvasId give.
 */
export async function readCanvasAs(user: CanvasActor, canvasId: string | undefined): Promise<CanvasAnswer<{ id: string; title: string; markdown: string; url: string }>> {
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

    const content = await readCanvasContent(canvas);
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
    return { status: 500, body: { error: 'Failed to read canvas' } };
  }
}

/**
 * Replaces a canvas's content with `body.markdown`, when `user` can edit it: the answer the SDK's
 * PATCH /canvases/:canvasId/markdown and the internal PATCH /api/internal/canvas/view/:canvasId give.
 */
export async function updateCanvasAs(user: CanvasActor, canvasId: string | undefined, body: unknown): Promise<CanvasAnswer<{ id: string; title: string; url: string }>> {
  try {
    const userId = user?.id;
    if (!userId) {
      return { status: 403, body: { error: 'Unauthorized' } };
    }

    const { markdown } = body as { markdown?: unknown };

    if (!canvasId) {
      return { status: 400, body: { error: 'canvasId is required' } };
    }

    if (!markdown || typeof markdown !== 'string') {
      return { status: 400, body: { error: 'markdown content is required' } };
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

    if (!(await writeCanvasContent(canvas.id, blocks, { markdown }))) {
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
    logger.error('[CANVAS-UPDATE] Error:', error);
    return { status: 500, body: { error: 'Failed to update canvas' } };
  }
}
