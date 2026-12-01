import { Request, Response } from 'express';
import { logger } from '../utils/logger';
import {
  CustomEmojiRepository,
  CreateCustomEmojiInput,
  CustomEmojiWithRelations,
} from '../database/repositories/customEmojiRepository';
import { getStorageService } from '../services/storage';
import { cleanupProxiedFile } from '../utils/attachmentUtils';
import { setSafeInlineImageHeaders } from '../utils/safeAttachmentDownload';
import type { Readable } from 'node:stream';
import { api } from '@xyne/shared';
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
   * Create a new custom emoji
   * POST /api/emojis
   * Body: { name: string }
   * Multipart form data: file (the emoji image)
   */
  createCustomEmoji = async (req: Request, res: Response): Promise<void> => {
    try {
      const file = (req as Express.Request & { file?: Express.Multer.File }).file;
      const { name } = req.body;
      const userId = req.user?.id;

      logger.info('Creating custom emoji', { userId, name, hasFile: !!file });

      // Validate user
      if (!userId) {
        await cleanupProxiedFile(file, {
          logPrefix: 'CUSTOM-EMOJI',
          successMessage: 'Cleaned up proxied emoji upload after failed request',
          failureMessage: 'Failed to clean up proxied emoji upload after failed request',
          storage: storageService,
        });
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      // Validate file
      if (!file) {
        res.status(400).json({ error: 'No file provided' });
        return;
      }

      // Validate file type (only images allowed for emojis)
      if (!file.mimetype.startsWith('image/')) {
        await cleanupProxiedFile(file, {
          logPrefix: 'CUSTOM-EMOJI',
          successMessage: 'Cleaned up proxied emoji upload after failed request',
          failureMessage: 'Failed to clean up proxied emoji upload after failed request',
          storage: storageService,
        });
        res.status(400).json({ error: 'Only image files are allowed for emojis' });
        return;
      }

      // Validate emoji name format (alphanumeric and underscores only, no colons)
      const sanitizedName = name.replace(/:/g, '').trim();
      if (!sanitizedName || sanitizedName.length > 50) {
        await cleanupProxiedFile(file, {
          logPrefix: 'CUSTOM-EMOJI',
          successMessage: 'Cleaned up proxied emoji upload after failed request',
          failureMessage: 'Failed to clean up proxied emoji upload after failed request',
          storage: storageService,
        });
        res.status(400).json({
          error: 'Invalid emoji name. Must be 1-50 characters (letters, numbers, underscores)',
        });
        return;
      }

      // Check if emoji with this name already exists
      const existingEmoji = await this.customEmojiRepository.findByName(sanitizedName);
      if (existingEmoji) {
        await cleanupProxiedFile(file, {
          logPrefix: 'CUSTOM-EMOJI',
          successMessage: 'Cleaned up proxied emoji upload after failed request',
          failureMessage: 'Failed to clean up proxied emoji upload after failed request',
          storage: storageService,
        });
        res.status(409).json({ error: 'An emoji with this name already exists' });
        return;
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
        await cleanupProxiedFile(file, {
          logPrefix: 'CUSTOM-EMOJI',
          successMessage: 'Cleaned up proxied emoji upload after failed request',
          failureMessage: 'Failed to clean up proxied emoji upload after failed request',
          storage: storageService,
        });
        res.status(500).json({ error: 'Failed to stream emoji file to storage' });
        return;
      }

      logger.info('Emoji file already streamed to storage', { gcsPath: emojiStoragePath });

      // Create the custom emoji
      const emojiData: CreateCustomEmojiInput = {
        name: sanitizedName,
        url: emojiStoragePath,
        createdBy: userId,
      };

      const emoji = await this.customEmojiRepository.create(emojiData);

      res.status(201).json({
        success: true,
        message: 'Custom emoji created successfully',
        emoji: transformEmoji(emoji),
      });

      logger.info(`Custom emoji created: ${sanitizedName} by user ${userId}`);
    } catch (error: any) {
      await cleanupProxiedFile((req as Express.Request & { file?: Express.Multer.File }).file, {
        logPrefix: 'CUSTOM-EMOJI',
        successMessage: 'Cleaned up proxied emoji upload after failed request',
        failureMessage: 'Failed to clean up proxied emoji upload after failed request',
        storage: storageService,
      });
      logger.error('Error creating custom emoji:', error);
      if (error.code === 'P2002') {
        res.status(409).json({ error: 'An emoji with this name already exists' });
        return;
      }

      res.status(500).json({ error: 'Internal server error' });
    }
  };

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
