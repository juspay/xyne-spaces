import { randomUUID } from 'node:crypto';
import { Request, RequestHandler, Response } from 'express';
import multer from 'multer';
import z from 'zod';
import { api } from '@xyne/spec';
import { ContractError, controller, stream as streamAnswer } from '@/framework/api';
import { normalizeMulterError } from '@/middleware/upload';
import { superpositionClient } from '@/services/superpositionClient';
import { storageService } from '@/services/storage';
import { callAdminAccessService } from '@/services/callAdminAccessService';
import { headerSetter, setSafeInlineImageHeaders, type HeaderTarget } from '@/utils/safeAttachmentDownload';
import { jpegDimensions } from '@/utils/jpegDimensions';
import { logger } from '@/utils/logger';

/**
 * Superposition key listing the preset call backgrounds, edited by hand:
 * `{ "items": [{ "id": "<id from the calls admin upload>", "label": "Office" }] }`.
 * Resolved with the caller's workspaceId as context, so a workspace can get its own set.
 */
export const CALL_BACKGROUNDS_KEY = 'call_backgrounds';

/**
 * Images live in the private bucket, in a folder per workspace so an id opens only in the workspace
 * that uploaded it. Ids are server-generated UUIDs, never paths.
 */
const STORAGE_PREFIX = 'call-backgrounds';
const imagePath = (workspaceId: string, id: string, variant: 'full' | 'thumb'): string =>
  `${STORAGE_PREFIX}/${workspaceId}/${id}${variant === 'thumb' ? '-thumb' : ''}.jpg`;

/** The client uploads pre-resized JPEGs (≤1280×720 and a small thumbnail). */
export const MAX_BACKGROUND_BYTES = 2 * 1024 * 1024;
export const MAX_BACKGROUND_THUMB_BYTES = 256 * 1024;

export const backgroundEntrySchema = z.object({
  id: z.string().uuid(),
  label: z.string().trim().min(1).max(40),
});

/** Pixel bounds the client resizes to; anything larger was not produced by the admin tab. */
const MAX_IMAGE_SIZE = { width: 1280, height: 720 };
const MAX_THUMB_SIZE = { width: 320, height: 180 };

const isJpeg = (buffer: Buffer): boolean =>
  buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;

/** A small file can still declare huge dimensions, which every client would decode into a texture. */
const fitsWithin = (buffer: Buffer, max: { width: number; height: number }): boolean => {
  const size = jpegDimensions(buffer);
  return (
    !!size &&
    size.width > 0 &&
    size.height > 0 &&
    size.width <= max.width &&
    size.height <= max.height
  );
};

/**
 * The storage path of a background image (`variant=thumb` for the thumbnail) in the caller's own
 * workspace, or null when the caller has none or the id is not a background id:
 * GET /api/calls/backgrounds/:id/image and its Claw twin.
 */
export const backgroundImagePath = (
  workspaceId: string | undefined,
  id: unknown,
  variant: unknown
): string | null => {
  const parsed = z.string().uuid().safeParse(id);
  if (!workspaceId || !parsed.success) return null;
  return imagePath(workspaceId, parsed.data, variant === 'thumb' ? 'thumb' : 'full');
};

/**
 * A background image's headers. Content never changes for an id, so it is cached as immutable —
 * privately, since the response is authenticated. Cross-origin readable because the camera
 * pipeline uploads it into WebGL (the global CORS middleware supplies the allow-origin headers).
 */
export const setBackgroundImageHeaders = (target: HeaderTarget): void => {
  setSafeInlineImageHeaders(target, 'image/jpeg');
  const set = headerSetter(target);
  set('Cache-Control', 'private, max-age=31536000, immutable');
  set('Cross-Origin-Resource-Policy', 'cross-origin');
};

export const callBackgroundController = {
  /**
   * GET /api/calls/backgrounds
   * Preset backgrounds for the call background picker. Invalid entries are dropped
   * (and logged) rather than failing the whole list.
   */
  list: async (req: Request, res: Response): Promise<void> => {
    try {
      const workspaceId = req.user?.workspaceId;
      const raw = await superpositionClient.getObjectValue(
        CALL_BACKGROUNDS_KEY,
        { items: [] },
        workspaceId ? { workspaceId } : {}
      );
      const items = z.object({ items: z.array(z.unknown()) }).safeParse(raw);
      const backgrounds = (items.success ? items.data.items : []).flatMap((item) => {
        const parsed = backgroundEntrySchema.safeParse(item);
        if (!parsed.success) {
          logger.warn(`[CallBackgrounds] Skipping invalid entry in '${CALL_BACKGROUNDS_KEY}'`);
          return [];
        }
        return [parsed.data];
      });
      res.json({ success: true, backgrounds });
    } catch (error) {
      logger.error('[CallBackgrounds] Failed to resolve backgrounds:', error);
      res.status(500).json({ success: false, error: 'Failed to load call backgrounds' });
    }
  },
};

/**
 * GET /api/calls/backgrounds/:id/image[?variant=thumb]
 * Streams a background from storage, with setBackgroundImageHeaders' headers.
 * A stream answer (not a file answer) so a storage error before the first byte still answers 404.
 */
export const callBackgroundImage = controller(api.calls.backgroundImage, async (input) => {
  const path = backgroundImagePath(input.user?.workspaceId, input.params.id, input.query.variant);
  if (!path) {
    throw new ContractError(404, { error: 'Background not found' });
  }
  let stream: NodeJS.ReadableStream;
  try {
    stream = await storageService.createReadStream(path);
  } catch (error) {
    logger.warn(`[CallBackgrounds] Background not readable ${path}:`, error);
    throw new ContractError(404, { error: 'Background not found' });
  }
  return streamAnswer(async (res) => {
    try {
      setBackgroundImageHeaders(res);
      stream.on('error', (error) => {
        logger.warn(`[CallBackgrounds] Failed to stream ${path}:`, error);
        if (!res.headersSent) res.status(404).json({ error: 'Background not found' });
        else res.destroy();
      });
      stream.pipe(res);
    } catch (error) {
      logger.warn(`[CallBackgrounds] Background not readable ${path}:`, error);
      if (!res.headersSent) res.status(404).json({ error: 'Background not found' });
    }
  });
});

// Call background images (preset list itself is edited in Superposition).
const parseBackgroundUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BACKGROUND_BYTES, files: 2 },
}).fields([
  { name: 'image', maxCount: 1 },
  { name: 'thumb', maxCount: 1 },
]);

/**
 * The upload step of POST /api/calls/admin/backgrounds: parses the multipart body, mapping multer
 * limit errors to 400/413 instead of letting them surface as a 500. (Workspace scope comes from the
 * area's group in api/routes.ts.)
 */
const backgroundUpload: RequestHandler = (req, res, next) =>
  parseBackgroundUpload(req, res, (err?: unknown) =>
    err ? next(normalizeMulterError(err, MAX_BACKGROUND_BYTES)) : next()
  );

/**
 * POST /api/calls/admin/backgrounds (multipart: `image`, `thumb`)
 * SCRIBE admins only. Stores the pair and returns the id to add to Superposition.
 */
export const uploadCallBackground = controller(
  api.calls.admin.uploadBackground,
  { upload: backgroundUpload },
  async (input) => {
    const user = input.user;
    if (!user) {
      throw new ContractError(401, { error: 'Unauthorized' });
    }
    if ((await callAdminAccessService.getScope(user.id)) !== 'ORG') {
      throw new ContractError(403, { error: 'Only workspace call admins can upload backgrounds' });
    }

    const image = input.files?.find((file) => file.fieldname === 'image');
    const thumb = input.files?.find((file) => file.fieldname === 'thumb');
    if (
      !image ||
      !thumb ||
      thumb.size > MAX_BACKGROUND_THUMB_BYTES ||
      !isJpeg(image.buffer) ||
      !isJpeg(thumb.buffer)
    ) {
      throw new ContractError(400, { error: 'Expected a JPEG image and thumbnail' });
    }
    if (!fitsWithin(image.buffer, MAX_IMAGE_SIZE) || !fitsWithin(thumb.buffer, MAX_THUMB_SIZE)) {
      throw new ContractError(400, {
        error: `Image must be at most ${MAX_IMAGE_SIZE.width}×${MAX_IMAGE_SIZE.height} and thumbnail at most ${MAX_THUMB_SIZE.width}×${MAX_THUMB_SIZE.height}`,
      });
    }

    const id = randomUUID();
    try {
      for (const [variant, file] of [
        ['full', image],
        ['thumb', thumb],
      ] as const) {
        await storageService.uploadFileV2(file.buffer, {
          path: imagePath(user.workspaceId, id, variant),
          contentType: 'image/jpeg',
          cacheControl: 'public, max-age=31536000, immutable',
          ifNotExists: true,
        });
      }
      logger.info(`[CallBackgrounds] Uploaded background ${id} by ${user.id}`);
      return { success: true as const, id };
    } catch (error) {
      logger.error('[CallBackgrounds] Upload failed:', error);
      throw new ContractError(500, { error: 'Failed to upload background' });
    }
  },
);
