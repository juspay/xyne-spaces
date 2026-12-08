import { z } from 'zod';
import { MessageType } from '@xyne/shared';
import { uploadFiles, UploadedFileResult } from '@/services/fileUploadService';
import { logger } from '@/utils/logger';
import { MessageAttachmentRepository } from '@/database/repositories/messageAttachmentRepository';
import { FileUploadEventType, FileUploadResponse } from '../types';
import { findOrCreateConversation } from './conversationUtils';
import { resolveSlackMentions } from '@/integrations/adapters/slack-webhook-tickets/utils/slackUserResolver';
import { SlackBlockKitParser } from '@/integrations/adapters/slack-webhook-tickets/utils/slackBlockKitParser';
import { config } from '@/config/env';

// Initialize Block Kit parser instance
const blockKitParser = new SlackBlockKitParser();

/**
 * Schema for validating ingestAttachment function parameters
 */
const IngestAttachmentParamsSchema = z.object({
  files: z.array(z.any()).min(1, 'Files are required'),
  channelId: z.string().min(1, 'Channel ID is required').trim(),
  userId: z.string().min(1, 'User ID is required').trim(),
  text: z.string().trim().optional(),
  markdownText: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  conversationId: z.string().trim().optional(),
  workspaceId: z.string().trim().optional(),
});

/**
 * Ingest attachment(s) into a conversation with optional text message
 * 
 * @param params - Parameters for ingesting attachment
 * @returns The result containing conversation, message, and attachment IDs
 */
export async function ingestAttachment(
  params: z.infer<typeof IngestAttachmentParamsSchema>
): Promise<FileUploadResponse> {
  try {
    // Validate parameters with Zod
    const paramsResult = IngestAttachmentParamsSchema.safeParse(params);

    if (!paramsResult.success) {
      const errorMessages = paramsResult.error.issues
        .map((err) => `${err.path.join('.')}: ${err.message}`)
        .join(', ');
      throw new Error(`Validation error: ${errorMessages}`);
    }

    const { files, channelId, userId, text, markdownText, metadata, conversationId, workspaceId } = paramsResult.data;

    // Upload files to GCS
    logger.info(`[INGEST-ATTACHMENT] Uploading ${files.length} file(s)`);
    const uploadedFiles: UploadedFileResult[] = await uploadFiles(files);

    let content: string;
    let isMarkdown: boolean;

    if (markdownText) {
      // Use raw markdown (e.g. frontmatter + result text from bot) — skip BlockKit parsing
      content = markdownText;
      isMarkdown = true;
    } else {
      // Resolve Slack mentions in text if text exists, then parse with BlockKit
      const botOauthToken = config.slackBotToken;
      let resolvedText = text;
      if (resolvedText) {
        resolvedText = await resolveSlackMentions(resolvedText, botOauthToken, false, workspaceId);
      }
      content = blockKitParser.parse({ text: resolvedText, attachments: undefined });
      isMarkdown = false;
    }

    // Reuse the find or create conversation logic
    const result = await findOrCreateConversation(
      channelId,
      userId,
      content,
      isMarkdown,
      conversationId,
      uploadedFiles,
      MessageType.BOT,
      metadata,
    );

    // Get created attachments from database
    const messageAttachmentRepository = new MessageAttachmentRepository();
    const attachments = await messageAttachmentRepository.findByMessageId(result.messageId);
    // The stored filename is sealed; echo the name this request uploaded (the row was written from
    // it), which is plain for a fresh upload.
    const uploadedNameByUrl = new Map(
      uploadedFiles.map(file => [file.fileUrl, typeof file.originalName === 'string' ? file.originalName : '']),
    );

    return {
      eventType: FileUploadEventType.FILE_UPLOADED,
      conversationId: result.conversationId,
      messageId: result.messageId,
      attachments: attachments.map(att => ({
        fileid: att.id,
        originalFilename: uploadedNameByUrl.get(att.url) ?? '',
        url: att.url,
        size: att.size,
        mimeType: att.mimetype,
      })),
    };
  } catch (error) {
    logger.error('[INGEST-ATTACHMENT] Error ingesting attachment:', error);
    throw error;
  }
}
