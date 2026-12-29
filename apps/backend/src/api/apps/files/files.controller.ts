import type { Readable } from 'stream';
import { api, derive } from '@xyne/spec';
import { normalizeStoragePath } from '@xyne/storage';
import { appPermission, botChannel } from '@/apps/access';
import { ingestAttachment } from '@/apps/core/fileUtils';
import { resolveChannelId } from '@/apps/utils/channelUtils';
import { config } from '@/config/env';
import { readRowFacts } from '@/database/readFacts';
import { MessageAttachmentRepository } from '@/database/repositories/messageAttachmentRepository';
import { ContractError, controller, file } from '@/framework/api';
import { uploadMultiple } from '@/middleware/upload';
import { assertAttachmentAccess } from '@/services/attachmentAccessService';
import { getStorageService, storageService } from '@/services/storage/index';
import { setSafeDownloadHeaders } from '@/utils/safeAttachmentDownload';
import { logger } from '@/utils/logger';
import { internal, requireUser } from '../../settings.helpers';

// ─── File uploads, a file's metadata and its download (Xyne Apps, bot token) ─────

const messageAttachmentRepository = new MessageAttachmentRepository();

/** GET /apps/files/info/:attachmentId */
export const fileInfo = controller(api.apps.files.info, { checks: { permission: appPermission('files:read') }, parent: { kind: 'attachment', from: 'params.attachmentId' } }, async (input) => {
  try {
    const user = requireUser(input.user);
    const attachment = await messageAttachmentRepository.findById(input.params.attachmentId);
    if (!attachment) throw new ContractError(404, { error: 'Attachment not found', code: 'NOT_FOUND' });
    const access = await assertAttachmentAccess(attachment, user.id, user.workspaceId);
    if (!access.ok) throw new ContractError(access.status, access.body as { error: string });
    return {
      id: attachment.id,
      originalFilename: attachment.originalFilename,
      mimetype: attachment.mimetype,
      size: attachment.size,
      width: attachment.width,
      height: attachment.height,
      thumbnailUrl: attachment.thumbnailUrl,
      createdAt: attachment.createdAt,
      conversationId: attachment.conversationId,
    };
  } catch (error) {
    throw internal(error, 'Error fetching file info:');
  }
});
/**
 * POST /apps/files/filesUpload: multipart `files` (up to 10, the upload step), posted as a bot
 * message with optional text in the channel or in `conversationId`'s thread.
 */
export const uploadFiles = controller(
  api.apps.files.upload,
  {
    upload: uploadMultiple,
    checks: { permission: appPermission('files:write'), channel: botChannel({ allowDm: false }) },
    parent: { kind: 'channel', from: 'access.channel.channelId' },
  },
  async ({ body, user, files }, reply) => {
    try {
      const { channelId, channelName, text, markdownText, metadata, conversationId } = body;
      const resolvedChannelId = await resolveChannelId(channelId, conversationId, channelName);

      // uploadMultiple also takes `thumbnails`, which an upload here ignores.
      const uploaded = (files ?? []).filter((file) => file.fieldname === 'files');
      if (uploaded.length === 0) throw new ContractError(400, { error: 'At least one file is required', code: 'MISSING_FILES' });

      let parsedMetadata: Record<string, unknown> | undefined;
      if (metadata) {
        try {
          parsedMetadata = JSON.parse(metadata) as Record<string, unknown>;
        } catch {
          throw new ContractError(400, { error: 'metadata must be valid JSON', code: 'VALIDATION_ERROR' });
        }
      }

      const result = await ingestAttachment({
        files: uploaded,
        channelId: resolvedChannelId,
        userId: user!.id, // the bot, from the verified app token
        text,
        markdownText,
        metadata: parsedMetadata,
        conversationId,
      });
      reply.status(201);
      return result;
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error uploading files:', error);
      if (error instanceof Error) {
        if (error.message.includes('not found')) throw new ContractError(404, { error: error.message, code: 'NOT_FOUND' });
        if (error.message.includes('required')) throw new ContractError(400, { error: error.message, code: 'VALIDATION_ERROR' });
      }
      throw new ContractError(500, { error: 'Internal server error' });
    }
  },
);

/**
 * GET /apps/files/download/:attachmentId: the file streamed from storage (a transcript from the
 * transcription bucket), named `download.<ext>` since the stored name is sealed. A client-file-
 * encryption request (the ingress transit proxy with `x-file-encryption`) gets the transit
 * container, whose length is unknown up front: Content-Length is sent only when storage knows it.
 */
export const downloadFile = controller(api.apps.files.download, { checks: { permission: appPermission('files:read') }, parent: { kind: 'attachment', from: 'params.attachmentId' } }, async (input, reply) => {
  try {
    const userId = input.user?.id;
    if (!userId) throw new ContractError(401, { error: 'Unauthorized', code: 'UNAUTHORIZED' });

    const attachment = await messageAttachmentRepository.findById(input.params.attachmentId);
    if (!attachment) throw new ContractError(404, { error: 'Attachment not found', code: 'NOT_FOUND' });

    const access = await assertAttachmentAccess(attachment, userId, input.user?.workspaceId);
    if (!access.ok) throw new ContractError(access.status, access.body as { error: string });

    const filePath = normalizeStoragePath(attachment.url);
    if (!filePath) throw new ContractError(404, { error: 'Attachment not yet uploaded', code: 'NOT_FOUND' });

    const meta = attachment.metadata as { type?: string } | null;
    const service = meta?.type === 'transcript' || meta?.type === 'identified_transcript'
      ? getStorageService(config.gcs.transcriptionBucketName)
      : storageService;

    // The original name is sealed: name the download by its extension only, so the file still
    // opens with the right app.
    const facts = await readRowFacts(
      'MessageAttachment',
      attachment,
      { originalFilename: { fileExtensionAsIs: derive.fileExtensionAsIs } },
      attachment.workspaceId,
    );
    const extension = facts.originalFilename?.fileExtensionAsIs;

    // A missing object was a failed read before (500), and stays one.
    const object = await service.getObject(filePath);
    if (!object) throw new Error(`Attachment object not found in storage: ${attachment.id}`);

    if (object.info.size !== undefined) reply.header('Content-Length', String(object.info.size));
    setSafeDownloadHeaders(reply, {
      mimetype: attachment.mimetype,
      filename: extension ? `download.${extension}` : 'download',
    });
    reply.header('Cache-Control', 'private, max-age=3600');

    // The framework pipes it into the response and destroys it if the client goes away.
    return file(object.stream as Readable);
  } catch (error) {
    throw internal(error, 'Error downloading file:', { error: 'Failed to download file' });
  }
});
