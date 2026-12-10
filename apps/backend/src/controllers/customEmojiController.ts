import { logger } from '../utils/logger';
import {
  CustomEmojiRepository,
  CreateCustomEmojiInput,
  CustomEmojiWithRelations,
} from '../database/repositories/customEmojiRepository';
import { getStorageService } from '../services/storage';
import { cleanupProxiedFile } from '../utils/attachmentUtils';
import { uploadSingle } from '../middleware/upload';
import { setSafeInlineImageHeaders } from '../utils/safeAttachmentDownload';
import type { Readable } from 'node:stream';
import { api } from '@xyne/spec';
import { config } from '../config/env';
import { ContractError, controller, file, type Reply } from '@/framework/api';

const storageService = getStorageService();

/**
 * Cross-origin headers for emoji image streaming (formerly routes/emojis.ts's middleware).
 * Allows only whitelisted origins from environment variables.
 */
const setCrossOriginHeaders = (referer: string | undefined, reply: Reply): void => {
  const allowedOrigins = config.cors.allowedMediaOrigins;

  if (referer) {
    // Extract origin from referer URL (protocol + host + port, without path)
    const url = new URL(referer);
    const origin = url.origin;

    // Check if origin is in allowed list
    if (allowedOrigins.includes(origin) || allowedOrigins.includes(origin + '/')) {
      reply.header('Access-Control-Allow-Origin', origin);
      reply.header('cross-origin-resource-policy', 'cross-origin');
      reply.header('Access-Control-Allow-Credentials', 'true');
    }
  }
};

/**
 * Transform a Prisma CustomEmoji to the frontend-friendly format
 */
export function transformEmoji(emoji: CustomEmojiWithRelations): any {
  return {
    id: emoji.id,
    name: emoji.name,
    url: emoji.url,
    createdAt: emoji.createdAt.toISOString(),
    createdBy: emoji.createdBy,
    creator: emoji.creator
      ? {
          id: emoji.creator.id,
          name: emoji.creator.name,
          email: emoji.creator.email,
          picture: emoji.creator.picture,
        }
      : null,
  };
}

export class CustomEmojiController {
  private customEmojiRepository: CustomEmojiRepository;

  constructor(customEmojiRepository: CustomEmojiRepository) {
    this.customEmojiRepository = customEmojiRepository;
  }

  /**
   * Creates a custom emoji from an uploaded file (POST /api/emojis): the answer's body (201), or
   * the refusal as a ContractError. The typed route (api.emojis.create) and the SDK dispatcher's
   * Express handler (createCustomEmoji) both answer with it.
   */
  private createEmoji = async (
    userId: string | undefined,
    file: Express.Multer.File | undefined,
    name: unknown,
  ): Promise<{ success: true; message: string; emoji: ReturnType<typeof transformEmoji> }> => {
    const cleanup = () =>
      cleanupProxiedFile(file, {
        logPrefix: 'CUSTOM-EMOJI',
        successMessage: 'Cleaned up proxied emoji upload after failed request',
        failureMessage: 'Failed to clean up proxied emoji upload after failed request',
        storage: storageService,
      });
    try {
      logger.info('Creating custom emoji', { userId, name, hasFile: !!file });

      // Validate user
      if (!userId) {
        await cleanup();
        throw new ContractError(401, { error: 'Unauthorized' });
      }

      // Validate file
      if (!file) {
        throw new ContractError(400, { error: 'No file provided' });
      }

      // Validate file type (only images allowed for emojis)
      if (!file.mimetype.startsWith('image/')) {
        await cleanup();
        throw new ContractError(400, { error: 'Only image files are allowed for emojis' });
      }

      // Validate emoji name format (alphanumeric and underscores only, no colons)
      // (a missing name throws here, answered 500 below, as before)
      const sanitizedName = (name as string).replace(/:/g, '').trim();
      if (!sanitizedName || sanitizedName.length > 50) {
        await cleanup();
        throw new ContractError(400, {
          error: 'Invalid emoji name. Must be 1-50 characters (letters, numbers, underscores)',
        });
      }

      // Check if emoji with this name already exists
      const existingEmoji = await this.customEmojiRepository.findByName(sanitizedName);
      if (existingEmoji) {
        await cleanup();
        throw new ContractError(409, { error: 'An emoji with this name already exists' });
      }

      logger.info('Processing streamed emoji upload', {
        fileName: file.originalname,
        fileSize: file.size,
        mimeType: file.mimetype,
      });

      // uploadSingle uses streamingStorage._handleFile -> storageService.uploadStream.
      // The file is expected to already be in object storage at this point.
      const emojiStoragePath = typeof file.path === 'string' ? file.path : '';
      if (!emojiStoragePath.startsWith('attachments/')) {
        logger.error('Expected streamed storage path is missing on uploaded emoji file', {
          fileName: file.originalname,
          hasPath: Boolean(file.path),
        });
        await cleanup();
        throw new ContractError(500, { error: 'Failed to stream emoji file to storage' });
      }

      logger.info('Emoji file already streamed to storage', { gcsPath: emojiStoragePath });

      // Create the custom emoji
      const emojiData: CreateCustomEmojiInput = {
        // Same id as the stored object's name.
        ...(file.attachmentId && { id: file.attachmentId }),
        name: sanitizedName,
        url: emojiStoragePath,
        createdBy: userId,
      };

      const emoji = await this.customEmojiRepository.create(emojiData);

      logger.info(`Custom emoji created: ${sanitizedName} by user ${userId}`);

      return {
        success: true,
        message: 'Custom emoji created successfully',
        emoji: transformEmoji(emoji),
      };
    } catch (error: any) {
      if (error instanceof ContractError) throw error;
      await cleanup();
      logger.error('Error creating custom emoji:', error);
      if (error.code === 'P2002') {
        throw new ContractError(409, { error: 'An emoji with this name already exists' });
      }

      throw new ContractError(500, { error: 'Internal server error' });
    }
  };

  /**
   * Create a new custom emoji
   * POST /api/emojis
   * Body: { name: string }
   * Multipart form data: file (the emoji image)
   */
  create = controller(api.emojis.create, { upload: uploadSingle({ maxBytes: 256 * 1024, nameAfterNewRow: true }) }, async (input, reply) => {
    const answer = await this.createEmoji(input.user?.id, input.files?.[0], input.body?.name);
    reply.status(201);
    return answer;
  });

  // DISABLED: route removed (/api/sdk); kept for reference. Re-enable by uncommenting.
  // /**
  //  * The same upload as an Express handler, for the SDK dispatcher (api/sdk/direct.ts), which runs
  //  * it after its own uploadSingle step.
  //  */
  // createCustomEmoji = async (req: Request, res: Response): Promise<void> => {
  //   try {
  //     const file = (req as Express.Request & { file?: Express.Multer.File }).file;
  //     res.status(201).json(await this.createEmoji(req.user?.id, file, req.body?.name));
  //   } catch (error) {
  //     if (!(error instanceof ContractError)) throw error;
  //     res.status(error.status).json(error.body);
  //   }
  // };

  /**
   * Stream emoji image
   * GET /api/emojis/:emojiId/stream
   */
  streamEmojiImage = controller(api.emojis.stream, async (input, reply) => {
    // Cross-origin headers for whitelisted origins, sent with every answer (formerly middleware).
    setCrossOriginHeaders(input.headers.referer, reply);
    try {
      const { emojiId } = input.params;

      const emoji = await this.customEmojiRepository.findById(emojiId);

      if (!emoji) {
        throw new ContractError(404, { error: 'Emoji not found' });
      }

      const gcsPath = emoji.url;

      // Check if file exists in GCS
      const fileExists = await storageService.fileExists(gcsPath);
      if (!fileExists) {
        logger.error(`Emoji file not found in GCS: ${gcsPath}`);
        throw new ContractError(404, { error: 'Emoji image not found' });
      }

      // Get file metadata to determine content type and size
      const metadata = await storageService.getFileMetadata(gcsPath);
      const fileSize = parseInt(String(metadata.size || '0'), 10);

      // Set response headers
      setSafeInlineImageHeaders(reply, metadata.contentType || 'image/png');
      reply.header('Content-Length', String(fileSize));
      reply.header('Cache-Control', 'public, max-age=31536000'); // Cache for 1 year

      // Stream the file directly from GCS (the framework pipes it and logs a failed stream)
      const stream = await storageService.createReadStream(gcsPath);
      return file(stream as Readable);
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error streaming emoji image:', error);
      throw new ContractError(500, { error: 'Failed to stream emoji image' });
    }
  });

}

export const customEmojiController = new CustomEmojiController(new CustomEmojiRepository());
