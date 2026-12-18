import { randomUUID } from 'crypto';
import {
  MessageAttachmentRepository,
  CreateMessageAttachmentInput,
} from '../database/repositories/messageAttachmentRepository';
import { ChannelParticipantRepository } from '../database/repositories/channelParticipantRepository';
import { storageService, getStorageService } from '../services/storage/index';
import { normalizeStoragePath } from '@xyne/storage';
import { logger } from '../utils/logger';
import { setSafeDownloadHeaders } from '../utils/safeAttachmentDownload';
import { getHeicRendition, HeicRenditionError, isHeicAttachment } from '../services/heicRenditionService';
import { heicRenditionQueue } from '../queues/heicRenditionQueue';
import { getVideoRendition, isVideoMimetype } from '../services/videoRenditionService';
import { videoRenditionQueue } from '../queues/videoRenditionQueue';
import { AttachmentEntityType, ChannelVisibility } from '@xyne/shared';
import { api, derive } from '@xyne/spec';
import {
  isAllowedSdlcUpload,
  SDLC_TRACK_FLAT_RELATION,
  SDLC_TRACK_MEMBERSHIP_RELATION,
} from '@xyne/shared/sdlc';
import { assertAttachmentAccess as assertAttachmentAccessShared, type AttachmentAccessResult } from '../services/attachmentAccessService';
import { uploadFiles } from '../services/fileUploadService';
import { fileTrackItemsTx } from '@/bypassAcl/transactions/sdlcTrackItemFiling';
import { config } from '../config/env';
import { vespaQueue } from '@/queues/vespaQueue';
import { fileSchema, SubApp } from '@/vespa/src/types';
import { DatabaseClient } from '../database/client';
import { NAMESPACE } from '@/vespa/vespaConfig';
import { isSupportedMimeType } from '@xyne/transform/file-processor';
import { cacheManager } from '../utils/cacheManager';
import type { IncomingHttpHeaders } from 'node:http';
import type { Readable } from 'node:stream';
import { findFormEntityValue } from '@/database/repositories/formEntityValueRepository';
import { isClientFileEncryption } from '@/middleware/clientFileEncryption';
import { SafeStorageService, type EncryptedLayout } from '@/services/storage/safeStorageService';
import { currentRequest } from '@/database/tenant/context';
import { ContractError, controller, file, type FileAnswer, type Reply } from '@/framework/api';
import { uploadMultiple } from '@/middleware/upload';
import type { AuthenticatedUser } from '@/types/express';
import type { DbMessageAttachment } from '@/database/db';
import { readRowFacts } from '@/database/readFacts';

const db = DatabaseClient.getInstance();

const TRANSCRIPTION_BUCKET_TYPES = new Set(['transcript', 'identified_transcript', 'recording']);
const NO_CACHE_TYPES = new Set(['transcript', 'identified_transcript']);

const getAttachmentType = (attachment: DbMessageAttachment): string =>
  (attachment.metadata as { type?: string } | null)?.type ?? '';

/** Transcripts and call recordings live in the transcription bucket. */
const getAttachmentStorage = (attachment: DbMessageAttachment): typeof storageService =>
  TRANSCRIPTION_BUCKET_TYPES.has(getAttachmentType(attachment))
    ? getStorageService(config.gcs.transcriptionBucketName)
    : storageService;

/** Transcripts can be rewritten, so they are never cached; other files are. */
const setAttachmentCacheHeaders = (reply: Reply, attachment: DbMessageAttachment): void => {
  if (NO_CACHE_TYPES.has(getAttachmentType(attachment))) {
    reply.header('Cache-Control', 'no-cache, no-store, must-revalidate');
    reply.header('Pragma', 'no-cache');
    reply.header('Expires', '0');
  } else {
    reply.header('Cache-Control', 'private, max-age=3600');
  }
};

/**
 * What a download needs from the sealed original filename: its extension (the header names the
 * file `download.<ext>`, since the name itself cannot go in a header) and whether it is HEIC.
 */
const attachmentNameFacts = async (
  attachment: DbMessageAttachment,
): Promise<{ downloadName: string; isHeic: boolean }> => {
  const facts = await readRowFacts(
    'MessageAttachment',
    attachment,
    { originalFilename: { fileExtensionAsIs: derive.fileExtensionAsIs, isHeic: derive.isHeic } },
    attachment.workspaceId,
  );
  const extension = facts.originalFilename?.fileExtensionAsIs ?? null;
  return {
    downloadName: extension ? `download.${extension}` : 'download',
    // isHeicAttachment's rule: the MIME type, else the file name's extension (the fact).
    isHeic: isHeicAttachment(attachment.mimetype, '') || (facts.originalFilename?.isHeic ?? false),
  };
};

/** An error body as the access/resolve helpers give it (`{ error, code? }`), for a ContractError. */
type ErrorBody = ConstructorParameters<typeof ContractError>[1];

/** Whether the current request's files travel as transit containers (clientFileEncryption). */
const isClientFileEncryptionRequest = (): boolean => {
  const req = currentRequest();
  return req !== null && isClientFileEncryption(req);
};

const normalizeOrigin = (value: string): string => value.replace(/\/+$/, '');

const resolveRequestOrigin = (headers: Readonly<IncomingHttpHeaders>): string | null => {
  const rawOrigin = headers.origin;
  if (typeof rawOrigin === 'string' && rawOrigin.length > 0) {
    return normalizeOrigin(rawOrigin);
  }

  const rawReferer = headers.referer;
  if (typeof rawReferer !== 'string' || rawReferer.length === 0) {
    return null;
  }

  try {
    return normalizeOrigin(new URL(rawReferer).origin);
  } catch {
    return null;
  }
};

/**
 * Cross-origin headers for media streaming (formerly the stream route's middleware in
 * routes/attachments.ts). Allows only whitelisted origins from environment variables.
 */
const setCrossOriginHeaders = (headers: Readonly<IncomingHttpHeaders>, reply: Reply): void => {
  const requestOrigin = resolveRequestOrigin(headers);
  const allowedOrigins = new Set(
    config.cors.allowedMediaOrigins.map((origin: string) => normalizeOrigin(origin))
  );

  if (requestOrigin && allowedOrigins.has(requestOrigin)) {
    reply.header('Access-Control-Allow-Origin', requestOrigin);
    reply.header('Cross-Origin-Resource-Policy', 'cross-origin');
    reply.header('Access-Control-Allow-Credentials', 'true');
    reply.header('Vary', 'Origin');
  }
};

/**
 * Bytes served for an open-ended range (`bytes=N-`). The player aborts the
 * response as soon as it has buffered enough, so this bounds how much work one
 * connection may do rather than how much is read up front. At the previous 1MB
 * a 4K stream (25-45 Mbps) needed several requests per second of video, and
 * every one of them paid the full resolve cost below before a byte moved.
 */
const RANGE_CHUNK_SIZE = 16 * 1024 * 1024;

/**
 * How long a resolved stream target stays reusable. Access revoked during this
 * window keeps working until the entry expires, which is the price of not
 * re-authorizing every chunk of an in-flight playback.
 */
const STREAM_TARGET_TTL_SECONDS = 30;

interface ResolvedStreamTarget {
  attachment: DbMessageAttachment;
  filePath: string;
  fileSize: number;
}

type StreamTargetResult =
  | { ok: true; target: ResolvedStreamTarget }
  | { ok: false; status: number; body: Record<string, string> };

/**
 * Make a value safe to interpolate into a log line. Route parameters reach the
 * logs from the request, and a CR/LF inside one would let a caller forge extra
 * log entries; the length cap keeps a long path from flooding a line.
 */
const forLog = (value: string): string => value.replace(/[\r\n]+/g, ' ').slice(0, 200);

/**
 * Resolutions currently in flight, keyed exactly like the TTL cache.
 *
 * On a cold cache the player opens several range requests at once, and every
 * one of them would otherwise run the full resolve — the attachment lookup, the
 * participant query and the storage HEAD — concurrently, precisely at the start
 * of playback where the stall was worst. Sharing the in-flight promise collapses
 * that burst into a single resolve. Entries are removed as soon as they settle,
 * so this never holds a result; the TTL cache does that.
 */
const inFlightStreamTargets = new Map<string, Promise<StreamTargetResult>>();

/** How long a READY compat rendition lookup is memoised (renditions are immutable). */
const COMPAT_RENDITION_TTL_SECONDS = 300;
/** Client retry hint while a compat rendition is being generated. */
const COMPAT_PENDING_RETRY_AFTER_SECONDS = 10;

interface ServedStreamFile {
  path: string;
  size: number;
  mimetype: string;
  filename: string;
}

/** `IMG_2311.MOV` → `IMG_2311.mp4`, for the compat rendition's Content-Disposition. */
export const toMp4Filename = (filename: string): string => {
  const base = (filename || 'video').replace(/\.[^./\\]+$/, '');
  return `${base || 'video'}.mp4`;
};

export class AttachmentController {
  private messageAttachmentRepository: MessageAttachmentRepository;
  private channelParticipantRepository: ChannelParticipantRepository;

  constructor() {
    this.messageAttachmentRepository = new MessageAttachmentRepository();
    this.channelParticipantRepository = new ChannelParticipantRepository();
  }

  private async pushVespaJobForAttachments(
    attachments: Array<{ id: string; mimetype: string }>,
    userId: string,
    workspaceId?: string
  ): Promise<void> {
    if (attachments.length === 0) return;

    // Filter only supported MIME types (PDF, DOCX, TXT, MD, etc.)
    const supportedAttachments = attachments.filter(att => isSupportedMimeType(att.mimetype));

    for (const attachment of supportedAttachments) {
      const base: Parameters<typeof vespaQueue.addJob>[0] = {
        schema: fileSchema,
        jobType: "feed",
        docId: attachment.id,
        app: SubApp.CHAT_ATTACHMENT,
        ...(workspaceId ? { workspaceId } : {}),
      };

      const logEnqueueFailure = async (error: any) => {
        logger.error(`[AttachmentController] Error queuing Vespa job for attachment ${attachment.id}:`, error);
        // Log failed insertion to Postgres
        try {
          if (db.vespaInsertionLogs && workspaceId) {
            await db.vespaInsertionLogs.create({
              data: {
                status: "FAILED",
                type: "INSERT",
                entityId: attachment.id,
                entityType: fileSchema,
                workspaceId,
                namespace: NAMESPACE,
                errorMessage: `Failed to enqueue Vespa job: ${error instanceof Error ? error.message : String(error)}`,
                errorDetails: JSON.stringify(error),
                userId: userId,
                createdAt: new Date(),
              },
            });
          }
        } catch (dbError) {
          logger.error('Failed to log Vespa insertion error to database:', dbError);
        }
      };

      // Job A — name-only feed (highest priority): makes the file searchable by
      // name in cmd+K within seconds, before the slow content parse finishes.
      // Gated by FILE_NAME_ONLY_FEED_ENABLED.
      if (config.fileNameOnlyFeed.enabled) {
        vespaQueue.addJob({ ...base, nameOnly: true }).catch(logEnqueueFailure);
      }
      // Job B — full-content feed: today's heavy parse + insert, enriches the
      // same docId with content.
      vespaQueue.addJob(base).catch(logEnqueueFailure);
    }
  }

  /**
   * Authorization for attachment reads (download / thumbnail). Delegates to the
   * shared attachment-access service so every attachment route enforces identical
   * checks.
   */
  private assertAttachmentAccess(
    attachment: DbMessageAttachment,
    userId: string,
    workspaceId?: string,
  ): Promise<AttachmentAccessResult> {
    return assertAttachmentAccessShared(attachment, userId, workspaceId);
  }

  /**
   * GET /api/attachments/:attachmentId/download
   * Stream file from GCS to client
   */
  downloadAttachment = controller(api.attachments.download, async (input, reply) => {
    try {
      const { attachmentId } = input.params;
      const userId = input.user?.id;

      if (!userId) {
        throw new ContractError(401, { error: 'Unauthorized - user not authenticated' });
      }

      // Get attachment metadata from database
      const attachment = await this.messageAttachmentRepository.findById(attachmentId);

      if (!attachment) {
        throw new ContractError(404, { error: 'Attachment not found'});
      }

      // Authorization: tenant + participant/creator checks
      const access = await this.assertAttachmentAccess(attachment, userId, input.user?.workspaceId);
      if (!access.ok) {
        throw new ContractError(access.status, access.body as ErrorBody);
      }

      const filePath = normalizeStoragePath(attachment.url);
      if (!filePath) {
        throw new ContractError(404, { error: 'Attachment not yet uploaded' });
      }

      const service = getAttachmentStorage(attachment);
      const nameFacts = await attachmentNameFacts(attachment);

      // Opt-in browser-renderable rendition: the original HEIC stays the
      // canonical bytes; ?format=webp serves a lossy (q85) WebP derivative
      // (generated + cached on first request).
      if (input.query.format === 'webp' && nameFacts.isHeic) {
        try {
          const webpBuffer = await getHeicRendition(service, filePath, 'full');

          reply.header('Content-Length', String(webpBuffer.length));
          setSafeDownloadHeaders(reply, {
            mimetype: 'image/webp',
            filename: 'download.webp',
          });
          setAttachmentCacheHeaders(reply, attachment);

          return file(webpBuffer);
        } catch (error) {
          const code = error instanceof HeicRenditionError ? error.code : 'CONVERSION_FAILED';
          if (code === 'PENDING') {
            void heicRenditionQueue.enqueueRenditions({ storagePath: filePath });
            throw new ContractError(503, { error: 'WebP rendition is being generated', code: 'PENDING' }, undefined, { 'Retry-After': '2' });
          }
          if (code === 'NOT_HEIC' || code === 'TOO_LARGE') {
            logger.info('[AttachmentController] HEIC rendition unavailable, serving original', {
              attachmentId,
              code,
            });
          } else {
            logger.warn('[AttachmentController] HEIC→WebP rendition failed', {
              attachmentId,
              code,
              error: error instanceof Error ? error.message : String(error),
            });
            throw new ContractError(502, { error: 'Failed to generate WebP rendition', code });
          }
        }
      }

      logger.info(`Streaming attachment ${attachmentId} from path: ${filePath}`);

      const buffer = await service.getFileBuffer(filePath);

      // Set response headers (safe disposition/type to prevent stored XSS)
      reply.header('Content-Length', String(buffer.length));
      setSafeDownloadHeaders(reply, {
        mimetype: attachment.mimetype,
        filename: nameFacts.downloadName,
      });

      setAttachmentCacheHeaders(reply, attachment);

      // Send the file
      return file(buffer);

    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error downloading attachment:', error);
      throw new ContractError(500, { error: 'Failed to download attachment' });
    }
  });

  /**
   * GET /api/attachments/:attachmentId/thumbnail
   * Download thumbnail for an attachment (if available)
   */
  downloadThumbnail = controller(api.attachments.thumbnail, async (input, reply) => {
    try {
      const { attachmentId } = input.params;
      const userId = input.user?.id;

      if (!userId) {
        throw new ContractError(401, { error: 'Unauthorized - user not authenticated' });
      }

      // Get attachment metadata from database
      const attachment = await this.messageAttachmentRepository.findById(attachmentId);

      if (!attachment) {
        throw new ContractError(404, { error: 'Attachment not found' });
      }

      // Authorization: tenant + participant/creator checks
      const access = await this.assertAttachmentAccess(attachment, userId, input.user?.workspaceId);
      if (!access.ok) {
        throw new ContractError(access.status, access.body as ErrorBody);
      }

      // Check if thumbnail exists
      // HEIC attachments have no upstream thumbnail (the image pipeline
      // can't decode HEVC), so generate one lazily from the original on
      // first request and serve the cached rendition afterwards.
      if (!attachment.thumbnailUrl) {
        const filePath = normalizeStoragePath(attachment.url);

        if (filePath && (await attachmentNameFacts(attachment)).isHeic) {
          try {
            const service = getAttachmentStorage(attachment);
            const thumbBuffer = await getHeicRendition(service, filePath, 'thumb');

            reply.header('Content-Length', String(thumbBuffer.length));
            setSafeDownloadHeaders(reply, {
              mimetype: 'image/webp',
              filename: 'thumbnail.webp',
            });
            reply.header('Cache-Control', 'private, max-age=3600');

            return file(thumbBuffer);
          } catch (error) {
            const code = error instanceof HeicRenditionError ? error.code : 'CONVERSION_FAILED';
            if (code === 'PENDING') {
              void heicRenditionQueue.enqueueRenditions({ storagePath: filePath });
              throw new ContractError(503, { error: 'Thumbnail is being generated', code: 'PENDING' }, undefined, { 'Retry-After': '2' });
            }
            if (code === 'NOT_HEIC' || code === 'TOO_LARGE') {
              logger.info('[AttachmentController] HEIC thumbnail unavailable', {
                attachmentId,
                code,
              });
            } else {
              logger.error('[AttachmentController] HEIC thumbnail generation failed', {
                attachmentId,
                error: error instanceof Error ? error.message : String(error),
              });
              throw new ContractError(500, { error: 'Failed to generate thumbnail' });
            }
          }
        }

        throw new ContractError(404, { error: 'Thumbnail not available for this attachment' });
      }

      const thumbnailPath = normalizeStoragePath(attachment.thumbnailUrl);

      logger.info(`Streaming thumbnail ${attachmentId} from path: ${thumbnailPath}`);

      const fileExists = await storageService.fileExists(thumbnailPath);
      if (!fileExists) {
        logger.error(`Thumbnail file not found: ${thumbnailPath}`);
        throw new ContractError(404, { error: 'Thumbnail file not found in storage' });
      }

      const metadata = await storageService.getFileMetadata(thumbnailPath);
      const fileSize = parseInt(String(metadata.size || '0'), 10);

      reply.header('Content-Type', 'image/jpeg');
      // An encrypted file goes out as the caller's transit container, not the stored size.
      if (!isClientFileEncryptionRequest()) reply.header('Content-Length', String(fileSize));
      reply.header('Content-Disposition', `inline; filename="thumbnail.jpg"`);
      reply.header('Cache-Control', 'private, max-age=3600');

      // The framework pipes the stream and logs/destroys it if it fails mid-way.
      const stream = await storageService.createReadStream(thumbnailPath);
      return file(stream as Readable);
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error downloading thumbnail:', error);
      throw new ContractError(500, { error: 'Failed to download thumbnail' });
    }
  });

  /**
   * Look up, authorize and size an attachment for streaming.
   *
   * Playback is a stream of range requests — one every few seconds, and more
   * while the player fills its buffer. Doing the attachment lookup, the
   * workspace/participant authorization queries and two storage HEAD calls on
   * every one of them put database and storage latency in front of each chunk,
   * which starved the player and surfaced as mid-playback stalls on
   * high-bitrate files. The result is therefore memoised per (user, attachment)
   * for STREAM_TARGET_TTL_SECONDS. Only successful resolutions are cached, so a
   * denial is always recomputed.
   *
   * The memo is per process. With several replicas a playback's chunks can land
   * on different pods, each paying its own resolve once per TTL; the security
   * trade documented on STREAM_TARGET_TTL_SECONDS holds per pod either way.
   */
  private resolveStreamTarget(
    attachmentId: string,
    userId: string,
    workspaceId: string | undefined,
  ): Promise<StreamTargetResult> {
    const cacheKey = `attachment-stream:${userId}:${workspaceId ?? 'none'}:${attachmentId}`;
    const cached = cacheManager.get<ResolvedStreamTarget>(cacheKey);
    if (cached) {
      return Promise.resolve({ ok: true, target: cached });
    }

    // A resolve for this key is already running — wait on it instead of running
    // a second copy of the same three round trips.
    const inFlight = inFlightStreamTargets.get(cacheKey);
    if (inFlight) {
      return inFlight;
    }

    const pending = this.loadStreamTarget(attachmentId, userId, workspaceId, cacheKey).finally(
      () => {
        inFlightStreamTargets.delete(cacheKey);
      },
    );
    inFlightStreamTargets.set(cacheKey, pending);
    return pending;
  }

  /** The uncached resolve. Only ever called through resolveStreamTarget. */
  private async loadStreamTarget(
    attachmentId: string,
    userId: string,
    workspaceId: string | undefined,
    cacheKey: string,
  ): Promise<StreamTargetResult> {
    const attachment = await this.messageAttachmentRepository.findById(attachmentId);
    if (!attachment) {
      return { ok: false, status: 404, body: { error: 'Attachment not found' } };
    }

    // Authorization: tenant + participant/creator checks
    const access = await this.assertAttachmentAccess(attachment, userId, workspaceId);
    if (!access.ok) {
      return access;
    }

    const filePath = normalizeStoragePath(attachment.url);
    if (!filePath) {
      return { ok: false, status: 404, body: { error: 'Attachment not yet uploaded' } };
    }

    // getFileMetadata already fails on a missing object, so the fileExists()
    // HEAD that used to precede it was a second round trip for the same answer.
    let fileSize: number;
    try {
      const metadata = await getAttachmentStorage(attachment).getFileMetadata(filePath);
      fileSize = parseInt(String(metadata.size || '0'), 10);
    } catch (error) {
      logger.error(`File not found in storage: ${forLog(filePath)}`, error);
      return { ok: false, status: 404, body: { error: 'File not found in storage' } };
    }

    // attachment.id, not the route parameter: the id is echoed back from the row
    // that was just loaded, so nothing user-supplied reaches the log line.
    logger.info(
      `Resolved attachment stream ${forLog(attachment.id)} -> ${forLog(filePath)} (${fileSize} bytes)`,
    );

    const target: ResolvedStreamTarget = { attachment, filePath, fileSize };
    // Transcripts are rewritten in place, so a remembered size would go stale.
    if (!NO_CACHE_TYPES.has(getAttachmentType(attachment))) {
      cacheManager.set(cacheKey, target, STREAM_TARGET_TTL_SECONDS);
    }
    return { ok: true, target };
  }

  /**
   * Resolve `?variant=compat` for an already-authorized attachment.
   *
   * - 404 VARIANT_DISABLED — VIDEO_RENDITION_ENABLED is off; clients keep the original.
   * - 400 NOT_VIDEO / UNSUPPORTED — not a chat video in the default bucket.
   * - 503 PENDING (+ Retry-After) — not generated yet; a job is enqueued and being consumed.
   * - 422 FAILED (no Retry-After) — not generated and the job could not be queued
   *   (Redis down, or no worker draining the queue), so clients stop polling.
   * - 409 NOT_NEEDED — the original is already H.264 SDR; play it.
   * - 422 FAILED / SKIPPED — no rendition will be available; offer download.
   */
  private async resolveCompatRendition(
    attachment: DbMessageAttachment,
    originalPath: string,
  ): Promise<
    | { ok: true; file: ServedStreamFile }
    | { ok: false; status: number; body: Record<string, string>; retryAfterSeconds?: number }
  > {
    if (!config.videoRenditionEnabled) {
      return { ok: false, status: 404, body: { error: 'Compatible variant is not enabled', code: 'VARIANT_DISABLED' } };
    }
    if (!isVideoMimetype(attachment.mimetype)) {
      return { ok: false, status: 400, body: { error: 'Compatible variant is only available for videos', code: 'NOT_VIDEO' } };
    }
    // Renditions are generated from, and cached in, the default bucket only.
    if (TRANSCRIPTION_BUCKET_TYPES.has(getAttachmentType(attachment))) {
      return { ok: false, status: 400, body: { error: 'Compatible variant is not available for this file', code: 'UNSUPPORTED' } };
    }

    const memoKey = `video-compat:${originalPath}`;
    const memo = cacheManager.get<ServedStreamFile>(memoKey);
    if (memo) return { ok: true, file: memo };

    const lookup = await getVideoRendition(storageService, originalPath);
    switch (lookup.state) {
      case 'ready': {
        const file: ServedStreamFile = {
          path: lookup.path,
          size: lookup.size,
          mimetype: 'video/mp4',
          filename: 'download.mp4',
        };
        cacheManager.set(memoKey, file, COMPAT_RENDITION_TTL_SECONDS);
        return { ok: true, file };
      }
      case 'pending': {
        // Only promise "come back later" when a job is really queued and being
        // consumed. If Redis is down or no worker is draining the queue, a 503 +
        // Retry-After would keep clients polling forever; 422 makes them stop
        // and show the original error instead.
        const queued = await videoRenditionQueue.enqueue({ storagePath: originalPath });
        if (!queued) {
          logger.warn('[AttachmentController] Compat rendition could not be queued; answering FAILED', {
            attachmentId: forLog(attachment.id),
          });
          return {
            ok: false,
            status: 422,
            body: { error: 'Compatible video is temporarily unavailable', code: 'FAILED' },
          };
        }
        return {
          ok: false,
          status: 503,
          body: { error: 'Compatible video is being prepared', code: 'PENDING' },
          retryAfterSeconds: COMPAT_PENDING_RETRY_AFTER_SECONDS,
        };
      }
      case 'not_needed':
        return { ok: false, status: 409, body: { error: 'Original video is already compatible', code: 'NOT_NEEDED' } };
      case 'skipped':
        return { ok: false, status: 422, body: { error: 'Compatible video is not available for this file', code: 'SKIPPED' } };
      default:
        return { ok: false, status: 422, body: { error: 'Compatible video could not be generated', code: 'FAILED' } };
    }
  }

  /**
   * The chunks of an encrypted file that cover the requested plaintext range, re-encrypted for
   * the caller: a transit container whose first chunk is `x-file-chunk-start`. The dashboard's
   * service worker (public/sw.js) decrypts them and answers the player with exactly
   * `x-file-range-start`..`x-file-range-end` of the `x-file-size`-byte file, so range reads
   * (seeking, pdf.js) work without the plaintext passing through here. An open-ended range is
   * answered with at most RANGE_CHUNK_SIZE bytes, as for a plain file.
   */
  private async streamEncryptedRange(
    range: string | undefined,
    reply: Reply,
    service: SafeStorageService,
    filePath: string,
    layout: EncryptedLayout,
    mimetype: string | null | undefined,
  ): Promise<FileAnswer> {
    const size = layout.plaintextSize;
    let start = 0;
    let end = size - 1;
    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      start = parseInt(parts[0] ?? '', 10);
      if (isNaN(start) || start < 0) {
        throw new ContractError(400, { error: 'Invalid Range header' });
      }
      if (size <= 0 || start >= size) {
        throw new ContractError(416, { error: 'Requested range not satisfiable' }, undefined, { 'Content-Range': `bytes */${size}` });
      }
      end = parts[1] ? parseInt(parts[1], 10) : Math.min(start + RANGE_CHUNK_SIZE - 1, size - 1);
      if (parts[1] && (isNaN(end) || end < start)) {
        throw new ContractError(400, { error: 'Invalid Range header' });
      }
      end = Math.min(end, size - 1);
    }

    const chunkSize = layout.header.chunkSize;
    const first = Math.floor(start / chunkSize);
    const last = size === 0 ? 0 : Math.floor(end / chunkSize);
    const stream = await service.openContainerChunks(filePath, layout, first, last);

    const contentType = mimetype && /^[\w.+-]+\/[\w.+-]+$/.test(mimetype) ? mimetype : 'application/octet-stream';
    const layoutHeaders: Record<string, string> = {
      'x-file-size': String(size),
      'x-file-chunk-start': String(first),
      'x-file-chunk-count': String(layout.totalChunks),
      'x-file-range-start': String(start),
      'x-file-range-end': String(end),
      'x-file-content-type': contentType,
    };
    reply.header('Content-Type', 'application/octet-stream');
    reply.header('Cache-Control', 'private, no-store');
    for (const [name, value] of Object.entries(layoutHeaders)) reply.header(name, value);
    // The service worker reads them cross-origin (the API is another origin in dev and desktop).
    reply.header('Access-Control-Expose-Headers', Object.keys(layoutHeaders).join(', '));

    // The framework pipes the stream; it is destroyed if the client goes away (a seek).
    return file(stream);
  }

  /**
   * GET /api/attachments/:attachmentId/stream
   * Stream video/audio files with range request support (HTTP 206 Partial Content)
   * This enables seeking in video players
   */
  streamAttachment = controller(api.attachments.stream, async (input, reply) => {
    // Cross-origin headers for video/audio playback from whitelisted origins, sent with every
    // answer (formerly the route's setCrossOriginHeaders middleware).
    setCrossOriginHeaders(input.headers, reply);
    try {
      const { attachmentId } = input.params;
      const userId = input.user?.id;

      // Verify user is authenticated
      if (!userId) {
        throw new ContractError(401, { error: 'Unauthorized - user not authenticated' });
      }

      const resolved = await this.resolveStreamTarget(attachmentId, userId, input.user?.workspaceId);
      if (!resolved.ok) {
        throw new ContractError(resolved.status, resolved.body as ErrorBody);
      }

      const { attachment } = resolved.target;
      const service = getAttachmentStorage(attachment);
      const range = input.headers.range;

      // An encrypted file for a client that decrypts it: the chunks covering the range, still
      // encrypted (for the dashboard's service worker to open), never the plaintext.
      if (isClientFileEncryptionRequest() && service instanceof SafeStorageService) {
        const layout = await service.encryptedLayout(resolved.target.filePath);
        if (layout) {
          return await this.streamEncryptedRange(range, reply, service, resolved.target.filePath, layout, attachment.mimetype);
        }
      }

      // `?variant=compat` asks for the H.264 SDR rendition (see
      // videoRenditionService). Any other value, or no value, keeps the
      // original byte-for-byte behaviour.
      let served: ServedStreamFile = {
        path: resolved.target.filePath,
        size: resolved.target.fileSize,
        mimetype: attachment.mimetype,
        filename: (await attachmentNameFacts(attachment)).downloadName,
      };
      if (input.query.variant === 'compat') {
        const compat = await this.resolveCompatRendition(attachment, resolved.target.filePath);
        if (!compat.ok) {
          throw new ContractError(compat.status, compat.body as ErrorBody, undefined, {
            ...(compat.retryAfterSeconds ? { 'Retry-After': String(compat.retryAfterSeconds) } : {}),
            'Cache-Control': 'no-store',
          });
        }
        served = compat.file;
      }
      const filePath = served.path;
      const fileSize = served.size;

      // The framework pipes the storage stream into the response and destroys it when the
      // response closes first (a seek mid-transfer), so nothing is left draining.
      const openStream = async (options?: { start: number; end: number }) =>
        file((await service.createReadStream(filePath, options)) as Readable);

      // Parse Range header (e.g., "bytes=0-1023")
      if (!range) {
        // No range requested - send entire file
        setSafeDownloadHeaders(reply, {
          mimetype: served.mimetype,
          filename: served.filename,
        });
        reply.header('Content-Length', String(fileSize));
        reply.header('Accept-Ranges', 'bytes');
        setAttachmentCacheHeaders(reply, attachment);

        return await openStream();
      }

      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10);

      // Validate start value
      if (isNaN(start) || start < 0) {
        throw new ContractError(400, { error: 'Invalid Range header' });
      }

      // A start at or past the end of the file is unsatisfiable. Answering 206
      // with a negative Content-Length instead leaves the player waiting for
      // bytes that never arrive.
      if (fileSize <= 0 || start >= fileSize) {
        throw new ContractError(416, { error: 'Requested range not satisfiable' }, undefined, { 'Content-Range': `bytes */${fileSize}` });
      }

      // An open-ended range is answered with at most RANGE_CHUNK_SIZE bytes.
      let end = parts[1]
        ? parseInt(parts[1], 10)
        : Math.min(start + RANGE_CHUNK_SIZE - 1, fileSize - 1);

      // Validate end value if it was parsed
      if (parts[1] && (isNaN(end) || end < start)) {
        throw new ContractError(400, { error: 'Invalid Range header' });
      }

      if (end >= fileSize) {
        end = fileSize - 1;
      }

      const chunkSize = end - start + 1;

      // Set headers for partial content
      reply.status(206); // Partial Content
      setSafeDownloadHeaders(reply, {
        mimetype: served.mimetype,
        filename: served.filename,
      });
      reply.header('Content-Length', String(chunkSize));
      reply.header('Content-Range', `bytes ${start}-${end}/${fileSize}`);
      reply.header('Accept-Ranges', 'bytes');
      setAttachmentCacheHeaders(reply, attachment);

      return await openStream({ start, end });
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error streaming attachment:', error);
      throw new ContractError(500, { error: 'Failed to stream attachment' });
    }
  });

  /**
   * The attachment upload: the stored `files` recorded as attachments of the entity. Shared by
   * the typed POST /attachments/upload and the SDK's upload (Express); each refusal is a
   * ContractError.
   */
  private uploadForEntity = async (
    user: AuthenticatedUser | undefined,
    body: Record<string, unknown>,
    files: Express.Multer.File[] | undefined,
  ): Promise<UploadedAttachments> => {
    try {
      const userId = user?.id;
      if (!userId) {
        throw new ContractError(401, { error: 'Unauthorized' });
      }

      const {
        entityId,
        entityType,
        fileMetadata: fileMetadataJson,
        sdlcParentType,
        sdlcParentId,
        sdlcTrackId,
      } = body as {
        entityId?: string;
        entityType?: AttachmentEntityType;
        fileMetadata?: string;
        sdlcParentType?: string;
        sdlcParentId?: string;
        sdlcTrackId?: string;
      };
      if (!entityId || !entityType) {
        throw new ContractError(400, { error: 'entityId and entityType are required' });
      }

      const allowedEntityTypes: AttachmentEntityType[] = [
        AttachmentEntityType.IMPACT,
        AttachmentEntityType.FORM_ENTITY_VALUE,
        AttachmentEntityType.SDLC_HUB,
      ];
      if (!allowedEntityTypes.includes(entityType)) {
        throw new ContractError(400, {
          error: `entityType '${entityType}' not supported by this endpoint`,
        });
      }

      // entityId is client-supplied. Confirm it references an entity in the caller's
      // workspace BEFORE writing attachments onto it and before the response returns any
      // pre-existing attachment ids/mimetypes for that entity.
      const callerWorkspaceId = user?.workspaceId;
      if (!callerWorkspaceId) {
        throw new ContractError(400, { error: 'Missing workspaceId' });
      }
      // An SDLC hub file is owned by the hub itself, so the entity to verify is the
      // channel — and membership of it, not just the workspace, is what earns the
      // right to put a file in its tree.
      if (entityType === AttachmentEntityType.SDLC_HUB) {
        const channel = await db.channel.findUnique({
          where: { id: entityId },
          select: { workspaceId: true, visibility: true },
        });
        if (!channel || channel.workspaceId !== callerWorkspaceId) {
          throw new ContractError(404, { error: 'Entity not found' });
        }
        if (channel.visibility !== ChannelVisibility.PUBLIC) {
          const isParticipant = await this.channelParticipantRepository.isParticipant(
            entityId,
            userId,
          );
          if (!isParticipant) {
            throw new ContractError(403, { error: 'Forbidden', message: 'You are not a member of this hub' });
          }
        }
      }

      // Where the file is filed in the hub's tree. Validated here and written
      // below in the same request: a Zero mutator would have to read the
      // attachment row this request is about to create, and the sync replica has
      // not caught up yet, so that edge write failed every time.
      let placement: { parentType: 'TRACK' | 'FOLDER'; parentId: string; trackId: string } | null =
        null;
      if (entityType === AttachmentEntityType.SDLC_HUB && sdlcParentId && sdlcTrackId) {
        const parentType = sdlcParentType === 'FOLDER' ? 'FOLDER' : 'TRACK';
        const trackEdge = await db.sdlcEntityLink.findFirst({
          where: {
            channelId: entityId,
            targetType: 'TRACK',
            targetId: sdlcTrackId,
            relationType: SDLC_TRACK_MEMBERSHIP_RELATION,
          },
          select: { id: true },
        });
        if (!trackEdge) {
          throw new ContractError(404, { error: 'Track not found in this hub' });
        }
        if (parentType === 'FOLDER') {
          const parentTrack = await db.sdlcEntityLink.findFirst({
            where: {
              channelId: entityId,
              sourceType: 'TRACK',
              targetType: 'FOLDER',
              targetId: sdlcParentId,
              relationType: SDLC_TRACK_FLAT_RELATION,
            },
            select: { sourceId: true },
          });
          if (!parentTrack || parentTrack.sourceId !== sdlcTrackId) {
            throw new ContractError(400, { error: 'Parent folder belongs to another track' });
          }
        } else if (sdlcParentId !== sdlcTrackId) {
          throw new ContractError(400, { error: 'A track can only file into itself' });
        }
        placement = { parentType, parentId: sdlcParentId, trackId: sdlcTrackId };
      }

      const entityWorkspaceId =
        entityType === AttachmentEntityType.SDLC_HUB
          ? callerWorkspaceId
          : entityType === AttachmentEntityType.IMPACT
            ? (await db.impact.findUnique({ where: { id: entityId }, select: { workspaceId: true } }))?.workspaceId
            : (await findFormEntityValue(db, { where: { id: entityId } }))?.workspaceId;
      if (!entityWorkspaceId) {
        // FORM_ENTITY_VALUE ids are minted client-side before the row exists; upload runs first,
        // then createV2 creates/verifies the row, so a missing row is legitimate and must not 404.
        if (entityType !== AttachmentEntityType.FORM_ENTITY_VALUE) {
          throw new ContractError(404, { error: 'Entity not found' });
        }
      } else if (entityWorkspaceId !== callerWorkspaceId) {
        // Existing row in another workspace: block cross-tenant attachment writes/leaks.
        throw new ContractError(404, { error: 'Entity not found' });
      }

      if (!files || files.length === 0) {
        throw new ContractError(400, { error: 'Files are required' });
      }

      // The picker's accept list is a convenience; this is the rule. A hub file
      // is something a reader opens in place, so archives and executables are
      // refused however they arrive.
      if (entityType === AttachmentEntityType.SDLC_HUB) {
        const refused = files
          .filter(file => !isAllowedSdlcUpload(file.originalname, file.mimetype))
          .map(file => file.originalname);
        if (refused.length > 0) {
          throw new ContractError(400, {
            error: 'Unsupported file type',
            message: `These files cannot be added to a hub: ${refused.join(', ')}`,
            files: refused,
          });
        }
      }

      let parsedFileMetadata: Array<{ fileIndex: number; hasThumbnail?: boolean; width?: number; height?: number }> = [];
      if (fileMetadataJson) {
        try {
          parsedFileMetadata = JSON.parse(fileMetadataJson);
        } catch (error) {
          logger.warn('Failed to parse fileMetadata:', error);
        }
      }

      const fileMetadataArray = parsedFileMetadata.map((metadata, index) => ({
        fileIndex: metadata.fileIndex ?? index,
        hasThumbnail: metadata.hasThumbnail ?? false,
        thumbnailIndex: metadata.hasThumbnail ? index : undefined,
        width: metadata.width,
        height: metadata.height,
      }));

      const uploadedFiles = await uploadFiles(files, undefined, fileMetadataArray);

      const workspaceId = user?.workspaceId;
      if (!workspaceId) {
        throw new Error('workspaceId required: no authenticated workspace');
      }
      const attachmentData: CreateMessageAttachmentInput[] = uploadedFiles.map(file => ({
        // Same id as the stored object's name.
        id: file.attachmentId ?? randomUUID(),
        entityId,
        entityType,
        originalFilename: file.originalName,
        size: file.fileSize,
        mimetype: file.mimeType,
        url: file.fileUrl,
        thumbnailUrl: file.thumbnailUrl ?? undefined,
        width: file.width,
        height: file.height,
        uploadedByUserId: userId,
        createdBy: userId,
        storageProvider: config.fileStorage.provider,
        conversationId: null,
        channelId: null,
        workspaceId,
        metadata: file.metadata || {},
      }));

      await this.messageAttachmentRepository.createMany(attachmentData);

      // Read back exactly the rows this request wrote. Their ids were generated
      // above for that reason: entityId is the hub channel for SDLC_HUB, so
      // asking for the entity's attachments would hand us every file in the hub,
      // and taking the newest few of those would pick up a concurrent upload by
      // another member — filing their file into this caller's folder.
      const createdIds = attachmentData.map(attachment => attachment.id as string);
      const savedAttachments =
        entityType === AttachmentEntityType.FORM_ENTITY_VALUE ||
        entityType === AttachmentEntityType.SDLC_HUB
          ? await this.messageAttachmentRepository.findByIds(createdIds)
          : await this.messageAttachmentRepository.findByEntityIdAndType(entityId, entityType);

      const responseAttachments = savedAttachments;

      if (placement && responseAttachments.length > 0) {
        await fileTrackItemsTx(
          db,
          {
            channelId: entityId,
            trackId: placement.trackId,
            parent: { type: placement.parentType, id: placement.parentId },
            items: responseAttachments.map(attachment => ({
              type: 'ATTACHMENT' as const,
              id: attachment.id,
            })),
          },
          { workspaceId, userId },
        );
      }

      if (responseAttachments.length > 0) {
        const attachments = responseAttachments.map(a => ({ id: a.id, mimetype: a.mimetype }));
        this.pushVespaJobForAttachments(attachments, userId, user?.workspaceId).catch(error => {
          logger.error(`[AttachmentController] Error pushing Vespa job for attachments for entity ${entityId}:`, error);
        });
      }

      return {
        success: true as const,
        count: attachmentData.length,
        attachments: responseAttachments.map(a => ({
          id: a.id,
          originalFilename: a.originalFilename,
          mimetype: a.mimetype,
          size: a.size,
          url: a.url,
          thumbnailUrl: a.thumbnailUrl,
        })),
      };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Error uploading attachments:', error);
      throw new ContractError(500, { error: 'Failed to upload attachments' });
    }
  };

  /**
   * POST /attachments/upload: files (multipart `files`) for an entity. Allowed entityTypes are
   * limited to surfaces that have explicitly opted in (IMPACT, FORM_ENTITY_VALUE for stage-form
   * DOC fields, SDLC_HUB). The answer includes the created attachment ids so callers can wire
   * them into subsequent mutations (e.g. a DOC field's FormEntityValues.plainValue).
   */
  upload = controller(api.attachments.upload, { upload: uploadMultiple }, async ({ user, body, files }) =>
    this.uploadForEntity(user, body, files?.filter(f => f.fieldname === 'files')),
  );

  // DISABLED: route removed (/api/sdk); kept for reference. Re-enable by uncommenting.
  // /** The SDK's attachment upload (Express): the typed POST /attachments/upload's step, answered on Express. */
  // uploadAttachments = async (req: Request, res: Response): Promise<void> => {
  //   try {
  //     const reqFiles = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
  //     const uploaded = await this.uploadForEntity(req.user, req.body ?? {}, reqFiles?.['files']);
  //     // The typed route's answer step: its contract opens the sealed file names.
  //     res.status(200).json(await answerAsContract(api.attachments.upload, req, uploaded));
  //   } catch (error) {
  //     if (!(error instanceof ContractError)) throw error;
  //     res.status(error.status).json(error.body);
  //   }
  // };
}


/** What an attachment upload answers. */
type UploadedAttachments = {
  success: true;
  count: number;
  attachments: Array<Pick<DbMessageAttachment, 'id' | 'originalFilename' | 'mimetype' | 'size' | 'url' | 'thumbnailUrl'>>;
};

/** The instance whose typed controllers (stream, download, thumbnail, upload) the API routes file places. */
export const attachmentController = new AttachmentController();
