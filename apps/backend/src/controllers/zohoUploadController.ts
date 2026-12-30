/**
 * Email Attachment Upload Controller
 *
 * POST /api/email/:conversationId/upload-attachments
 *
 * Provider-agnostic: dispatches each request to a strategy based on the
 * channel's connected source.
 *   • Zoho            → posts to Zoho's `/api/v1/uploads`, returns Zoho-native ids.
 *   • Microsoft/Google → uploads to GCS via the shared storage service and
 *                        stages a `MessageAttachment` row; returns the row id.
 *
 * (Filename kept as `zohoUploadController` for route-import stability.)
 */

import type { NextFunction, Request, RequestHandler, Response } from 'express';
import axios from 'axios';
import FormData from 'form-data';
import multer from 'multer';
import type { DbExternalSource } from '@/database/db';
import { AttachmentEntityType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { ChannelExternalSourceResolver } from '@/services/channelExternalSourceResolver';
import { ChannelRepository } from '@/database/repositories/channelRepository';
import { ExternalSourceRepository } from '@/database/repositories/externalSourceRepository';
import { ConversationRepository } from '@/database/repositories/conversationRepository';
import { ChannelParticipantRepository } from '@/database/repositories/channelParticipantRepository';
import { decrypt } from '@/services/encryptionService';
import { uploadFiles } from '@/services/fileUploadService';
import { repositories } from '@/database/repositories';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import { ExternalSourcePlatform } from '@/integrations/core/types';

const PENDING_ENTITY_PREFIX = 'pending-email:';
const PENDING_COMPOSE_ENTITY_PREFIX = 'pending-compose:';

// Email attachment limits — match Gmail's 25MB per-message ceiling.
// (Moved from routes/email.ts with the upload routes.)
const MAX_ATTACHMENT_FILES = 10;
const MAX_ATTACHMENT_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25MB per file

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_ATTACHMENT_FILE_SIZE_BYTES,
    files: MAX_ATTACHMENT_FILES,
  },
});

// Translate Multer's limit errors into actionable 400s the frontend can toast.
const handleAttachmentUploadErrors = (
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction,
) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({
        error: `Attachment exceeds the ${MAX_ATTACHMENT_FILE_SIZE_BYTES / (1024 * 1024)}MB per-file limit.`,
      });
    }
    if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
      return res.status(400).json({
        error: `You can attach at most ${MAX_ATTACHMENT_FILES} files per email.`,
      });
    }
    return res.status(400).json({ error: err.message });
  }
  return next(err);
};

/** The email upload routes' upload step: up to 10 `files`, 25MB each, limit errors as 400s. */
const emailAttachmentUpload: RequestHandler = (req, res, next) =>
  upload.array('files', MAX_ATTACHMENT_FILES)(req, res, err =>
    handleAttachmentUploadErrors(err, req, res, next),
  );

interface UploadContext {
  files: Express.Multer.File[];
  externalSource: DbExternalSource;
  conversationId?: string;
  channelId: string;
  userId: string;
  workspaceId: string;
}

interface UploadOutcome {
  ids: string[];
  failures: Array<{ filename: string; error: string }>;
}

type Uploader = (ctx: UploadContext) => Promise<UploadOutcome>;

export class ZohoUploadController {
  private channelExternalSourceResolver = new ChannelExternalSourceResolver();
  private externalSourceRepo = new ExternalSourceRepository();
  private channelRepo = new ChannelRepository();
  private conversationRepo = new ConversationRepository();
  private channelParticipantRepo = new ChannelParticipantRepository();

  // Strategy table — one entry per supported source type. Adding a provider
  // = registering a new uploader here.
  private readonly uploaders: Record<string, Uploader> = {
    [ExternalSourcePlatform.ZOHO]: this.uploadToZoho.bind(this),
    [ExternalSourcePlatform.MICROSOFT]: this.uploadToGcsAndStage.bind(this),
    [ExternalSourcePlatform.GOOGLE]: this.uploadToGcsAndStage.bind(this),
    [ExternalSourcePlatform.SLACK_DESK]: this.uploadToGcsAndStage.bind(this),
    [ExternalSourcePlatform.APP_DESK]: this.uploadToGcsAndStage.bind(this),
  };

  uploadAttachments = controller(api.email.uploadAttachments, { upload: emailAttachmentUpload }, async (input) => {
    try {
      const { conversationId } = input.params;
      const files = input.files;

      if (!files || files.length === 0) {
        throw new ContractError(400, { error: 'No files uploaded' });
      }

      const userId = input.user?.id;
      if (!userId) throw new ContractError(401, { error: 'Unauthenticated' });

      const conversation = await this.conversationRepo.findById(conversationId);
      if (!conversation) throw new ContractError(404, { error: 'Conversation not found' });

      const channel = await this.channelRepo.findById(conversation.channelId);
      if (!channel) throw new ContractError(404, { error: 'Channel not found' });

      // Membership gate: only participants of the conversation's channel may
      // stage attachments into it. Mirrors the reply/compose ACL in
      // emailController so uploads can't plant files into channels (or other
      // tenants) the caller does not belong to.
      const isMember = await this.channelParticipantRepo.isParticipant(channel.id, userId);
      if (!isMember) {
        logger.warn('[emailUpload] Upload blocked: user is not a channel member', {
          userId,
          channelId: channel.id,
          conversationId,
        });
        throw new ContractError(403, { error: 'Not a member of this channel' });
      }

      // The resolver finds mailboxes only (what an email is sent from); a Slack or app desk's
      // reply stages its files here too.
      const externalSource =
        (await this.channelExternalSourceResolver.resolveForChannel(channel.id)) ??
        (await this.externalSourceRepo.findChannelSource(channel.id, {
          sourceTypes: [ExternalSourcePlatform.SLACK_DESK, ExternalSourcePlatform.APP_DESK],
        }));
      if (!externalSource) throw new ContractError(404, { error: 'External source not found' });

      const uploader = this.uploaders[externalSource.sourceType];
      if (!uploader) {
        throw new ContractError(400, { error: `Unsupported source type: ${externalSource.sourceType}` });
      }

      const { ids: attachmentIds, failures } = await uploader({
        files,
        externalSource,
        conversationId,
        channelId: channel.id,
        userId,
        workspaceId: channel.workspaceId,
      });

      return {
        success: true as const,
        attachmentIds,
        ...(failures.length > 0 && { failures }),
      };
    } catch (error: any) {
      if (error instanceof ContractError) throw error;
      logger.error('[emailUpload] Failed to upload attachments:', error);
      throw new ContractError(500, {
        error: 'Failed to upload attachments',
        message: error?.message ?? 'unknown',
      });
    }
  });

  uploadComposeAttachments = controller(api.email.uploadComposeAttachments, { upload: emailAttachmentUpload }, async (input) => {
    try {
      const { channelId } = input.params;
      const files = input.files;

      if (!files || files.length === 0) {
        throw new ContractError(400, { error: 'No files uploaded' });
      }

      const userId = input.user?.id;
      if (!userId) throw new ContractError(401, { error: 'Unauthenticated' });

      const channel = await this.channelRepo.findById(channelId);
      if (!channel) throw new ContractError(404, { error: 'Channel not found' });

      // Membership gate: only participants of the channel may stage compose
      // attachments into it (prevents cross-channel / cross-tenant planting).
      const isMember = await this.channelParticipantRepo.isParticipant(channel.id, userId);
      if (!isMember) {
        logger.warn('[emailUpload] Compose upload blocked: user is not a channel member', {
          userId,
          channelId: channel.id,
        });
        throw new ContractError(403, { error: 'Not a member of this channel' });
      }

      const externalSource = await this.channelExternalSourceResolver.resolveForChannel(channel.id);
      if (!externalSource) throw new ContractError(404, { error: 'External source not found' });

      const uploader = this.uploaders[externalSource.sourceType];
      if (!uploader) {
        throw new ContractError(400, { error: `Unsupported source type: ${externalSource.sourceType}` });
      }

      const { ids: attachmentIds, failures } = await uploader({
        files,
        externalSource,
        channelId: channel.id,
        userId,
        workspaceId: channel.workspaceId,
      });

      return {
        success: true as const,
        attachmentIds,
        ...(failures.length > 0 && { failures }),
      };
    } catch (error: any) {
      if (error instanceof ContractError) throw error;
      logger.error('[emailUpload] Failed to upload compose attachments:', error);
      throw new ContractError(500, {
        error: 'Failed to upload attachments',
        message: error?.message ?? 'unknown',
      });
    }
  });

  // ─── Zoho strategy (unchanged behavior) ────────────────────────────────────

  private async uploadToZoho(ctx: UploadContext): Promise<UploadOutcome> {
    const credentials = JSON.parse(decrypt(ctx.externalSource.credentials));

    let accessToken: string;
    let orgId: string;

    if (credentials.refreshToken && credentials.clientId && credentials.clientSecret) {
      // OAuth-refresh-token credential format.
      const { ZohoService } = await import('@/services/zohoService');
      const zohoService = new ZohoService(credentials, ctx.externalSource.id);
      accessToken = await zohoService.getAccessToken(
        'Desk.tickets.CREATE Desk.basic.CREATE',
      );
      orgId = credentials.orgId;
    } else if (credentials.apiKey) {
      // Legacy api-key credential format.
      accessToken = credentials.apiKey;
      orgId = credentials.orgId;
    } else {
      throw new Error('Unknown Zoho credential format. Expected apiKey or refreshToken format.');
    }

    const settled = await Promise.allSettled(
      ctx.files.map(file => this.uploadFileToZoho(file, accessToken, orgId)),
    );
    const ids: string[] = [];
    const failures: UploadOutcome['failures'] = [];
    settled.forEach((r, i) => {
      const filename = ctx.files[i]?.originalname ?? '<unknown>';
      if (r.status === 'fulfilled' && r.value) {
        ids.push(r.value);
      } else if (r.status === 'fulfilled' && !r.value) {
        failures.push({
          filename,
          error: 'Zoho upload returned no attachment id',
        });
      } else if (r.status === 'rejected') {
        failures.push({
          filename,
          error: r.reason instanceof Error ? r.reason.message : 'unknown',
        });
      }
    });
    return { ids, failures };
  }

  private async uploadFileToZoho(
    file: Express.Multer.File,
    accessToken: string,
    orgId: string,
  ): Promise<string | null> {
    try {
      const formData = new FormData();
      formData.append('file', file.buffer, {
        filename: file.originalname,
        contentType: file.mimetype,
      });
      const response = await axios.post(
        'https://desk.zoho.com/api/v1/uploads',
        formData,
        {
          headers: {
            ...formData.getHeaders(),
            orgId,
            Authorization: `Zoho-oauthtoken ${accessToken}`,
          },
          maxBodyLength: Infinity,
          maxContentLength: Infinity,
        },
      );
      return response.data.id as string;
    } catch (error: any) {
      logger.error(`[emailUpload] Zoho upload failed: ${error?.message}`);
      return null;
    }
  }

  // ─── GCS strategy (Microsoft / Google) ─────────────────────────────────────

  // Uploads to GCS and stages a MessageAttachment row with a sentinel
  // entityId. The reply-send path resolves these by id, fetches the bytes
  // back from GCS, attaches them to the outbound mail, and rewires the row's
  // entityId to the new Email.id so the file shows under the sent message.
  private async uploadToGcsAndStage(ctx: UploadContext): Promise<UploadOutcome> {
    const uploaded = await uploadFiles(ctx.files);
    if (uploaded.length === 0) return { ids: [], failures: [] };

    const pendingEntityId = ctx.conversationId
      ? `${PENDING_ENTITY_PREFIX}${ctx.conversationId}`
      : `${PENDING_COMPOSE_ENTITY_PREFIX}${ctx.channelId}`;

    const results = await Promise.allSettled(
      uploaded.map(file =>
        repositories.messageAttachments.create({
          entityId: pendingEntityId,
          entityType: AttachmentEntityType.EMAIL,
          originalFilename: file.originalName,
          size: file.fileSize,
          mimetype: file.mimeType,
          ...(file.attachmentId && { id: file.attachmentId }),
          url: file.fileUrl,
          ...(file.thumbnailUrl ? { thumbnailUrl: file.thumbnailUrl } : {}),
          ...(file.width !== undefined ? { width: file.width } : {}),
          ...(file.height !== undefined ? { height: file.height } : {}),
          uploadedByUserId: ctx.userId,
          createdBy: ctx.userId,
          storageProvider: config.fileStorage.provider,
          conversationId: ctx.conversationId ?? null,
          channelId: ctx.channelId ?? null,
          workspaceId: ctx.workspaceId,
          metadata: { pending: true, pendingEntityId, ...(file.metadata ?? {}) },
        }),
      ),
    );

    const ids: string[] = [];
    const failures: UploadOutcome['failures'] = [];
    results.forEach((r, i) => {
      // uploadFiles names a request upload with its (plain) request filename; only copies of stored
      // attachments carry a sealed name, and none reach here.
      const name = uploaded[i]?.originalName;
      const filename = typeof name === 'string' ? name : '<unknown>';
      if (r.status === 'fulfilled') {
        ids.push(r.value.id);
      } else {
        const error = r.reason instanceof Error ? r.reason.message : 'unknown';
        logger.error(`[emailUpload] Failed to stage attachment for ${filename}: ${error}`);
        failures.push({ filename, error });
      }
    });
    return { ids, failures };
  }
}


/** The instance whose typed controllers (the two email upload routes) the API routes file places. */
export const zohoUploadController = new ZohoUploadController();
