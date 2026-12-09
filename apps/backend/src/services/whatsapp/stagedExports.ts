import { randomUUID } from 'crypto';
import { createReadStream } from 'fs';
import { rm } from 'fs/promises';
import type { UnreadableString } from '@xyne/spec';
import { whatsappNameValue } from '@xyne/transform';
import { ingestHeld } from '@/services/encryption/sealedBuilder';
import { redisService } from '@/services/redisService';
import { getStorageService } from '@/services/storage';
import { logger } from '@/utils/logger';

/**
 * A WhatsApp export staged for import: the files the dashboard uploaded from it (client-encrypted,
 * stored under the workspace storage key with neutral names) and what the backend may know of
 * their names. Kept in Redis for a week; the files live under `folder` in the default bucket.
 */

const TTL_SECONDS = 60 * 60 * 24 * 7;
/** The key earlier staged archives (whole .zip files) were kept under: one found there in the old shape is refused. */
const recordKey = (stagedFileId: string): string => `whatsapp:bulk:staged:${stagedFileId}`;

/** The shape of a staged export; a record without it was a whole archive staged before chats were imported encrypted. */
const STAGED_FORMAT = 2;

export const WHATSAPP_UPLOAD_AGAIN_MESSAGE =
  'This WhatsApp export was uploaded before chats were imported encrypted. Upload it again to import it.';

export type StagedWhatsAppMedia = {
  path: string;
  size: number;
  mimeType: string;
  /** Its name as `message_attachments.originalFilename` stores it (ciphertext where that is encrypted). */
  name: string;
  /** The keyed hashes a message's file reference matches it by. */
  keys: string[];
  /** A shared contact (.vcf): its contacts are shown in the message that refers to it. */
  vcf: boolean;
};

export interface StagedWhatsAppExport {
  format: typeof STAGED_FORMAT;
  stagedFileId: string;
  workspaceId: string;
  uploaderUserId: string;
  folder: string;
  /** The archive's name, encrypted. */
  originalName: string | null;
  /** The chat's name, encrypted, and the keyed hash of the slug earlier imports named their source by. */
  chatName: string | null;
  chatSlugKey: string | null;
  chat: { path: string; size: number };
  media: StagedWhatsAppMedia[];
  uploadedAt: string;
  consumedAt: string | null;
}

export class StagedExportError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

type ExportName = { kind: 'archive' } | { kind: 'chat'; slugKey: string } | { kind: 'file'; index: number; keys: string[]; extension: string | null };

class StagedWhatsAppExports {
  async get(stagedFileId: string): Promise<StagedWhatsAppExport | null> {
    const raw = await redisService.getClient().get(recordKey(stagedFileId));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as StagedWhatsAppExport;
    } catch {
      return null;
    }
  }

  /**
   * The workspace's staged export `stagedFileId`, ready to import. An archive staged whole before
   * chats were imported encrypted is deleted (its file and record) and refused: it must be
   * uploaded again.
   */
  async require(stagedFileId: string, workspaceId: string): Promise<StagedWhatsAppExport> {
    const stage = await this.get(stagedFileId);
    if (!stage || stage.workspaceId !== workspaceId) throw new StagedExportError(404, `Staged file not found: ${stagedFileId}`);
    if (stage.format !== STAGED_FORMAT) {
      await this.dropLegacy(stagedFileId, (stage as { gcsPath?: unknown }).gcsPath);
      throw new StagedExportError(409, WHATSAPP_UPLOAD_AGAIN_MESSAGE);
    }
    if (stage.consumedAt) throw new StagedExportError(409, `Staged file was already imported: ${stagedFileId}`);
    return stage;
  }

  async markConsumed(stage: StagedWhatsAppExport): Promise<void> {
    await this.save({ ...stage, consumedAt: new Date().toISOString() });
  }

  /**
   * Stores files uploaded for an export: on the first call (no `stagedFileId`) its chat file
   * makes a new staged export; later calls add media. `names` is the export's names as one
   * value (`WhatsAppExportNames` JSON), encrypted: the encryption service reads them into keyed
   * hashes and their stored form. The uploads are the request's client-encrypted files, stored
   * re-encrypted under the workspace storage key; the temporary files are removed either way.
   */
  async stage(input: {
    workspaceId: string;
    uploaderUserId: string;
    stagedFileId?: string;
    names: UnreadableString;
    chat?: Express.Multer.File;
    media: Express.Multer.File[];
  }): Promise<StagedWhatsAppExport> {
    try {
      let stage: StagedWhatsAppExport | null = null;
      if (input.stagedFileId) {
        stage = await this.require(input.stagedFileId, input.workspaceId);
        if (input.chat) throw new StagedExportError(400, 'The chat file is staged with the export\'s first upload');
      } else if (!input.chat) {
        throw new StagedExportError(400, 'The first upload of an export must hold its chat file');
      }

      const names = (await ingestHeld(input.workspaceId, 'whatsappNames', { names: input.names })).map(record => ({
        facts: record.facts as ExportName,
        name: record.values[whatsappNameValue.name] ?? '',
      }));
      const files = names.filter((n): n is { facts: Extract<ExportName, { kind: 'file' }>; name: string } => n.facts.kind === 'file');
      if (files.length !== input.media.length) {
        throw new StagedExportError(400, `names lists ${files.length} media file(s) for ${input.media.length} uploaded`);
      }

      const stagedFileId = stage?.stagedFileId ?? randomUUID();
      const folder = stage?.folder ?? `whatsapp-migrations/${input.workspaceId}/${stagedFileId}`;
      const storage = getStorageService();
      const store = async (file: Express.Multer.File, path: string, contentType: string): Promise<number> =>
        (await storage.uploadStreamToPath(createReadStream(file.path), { path, contentType })).size ?? file.size;

      const next: StagedWhatsAppExport = stage ?? {
        format: STAGED_FORMAT,
        stagedFileId,
        workspaceId: input.workspaceId,
        uploaderUserId: input.uploaderUserId,
        folder,
        originalName: names.find(n => n.facts.kind === 'archive')?.name ?? null,
        chatName: null,
        chatSlugKey: null,
        chat: { path: `${folder}/chat`, size: await store(input.chat!, `${folder}/chat`, 'text/plain') },
        media: [],
        uploadedAt: new Date().toISOString(),
        consumedAt: null,
      };
      if (!stage) {
        const chat = names.find((n): n is { facts: Extract<ExportName, { kind: 'chat' }>; name: string } => n.facts.kind === 'chat');
        next.chatName = chat?.name ?? null;
        next.chatSlugKey = chat?.facts.slugKey ?? null;
      }
      for (const [i, file] of input.media.entries()) {
        const { facts, name } = files.find(f => f.facts.index === i)!;
        const path = `${folder}/media-${next.media.length}`;
        const mimeType = file.mimetype || 'application/octet-stream';
        next.media.push({ path, size: await store(file, path, mimeType), mimeType, name, keys: facts.keys, vcf: facts.extension === 'vcf' });
      }
      await this.save(next);
      return next;
    } finally {
      await Promise.all([input.chat, ...input.media].map(file => (file?.path ? rm(file.path, { force: true }).catch(() => undefined) : undefined)));
    }
  }

  /** Removes a staged export's chat file: the import read it, and keeps only the records it made. */
  async dropChat(stage: StagedWhatsAppExport): Promise<void> {
    await getStorageService()
      .deleteFile(stage.chat.path)
      .catch(error => logger.warn('[WhatsAppMigration] Failed to delete a staged chat', { stagedFileId: stage.stagedFileId, error: errorText(error) }));
  }

  /** Removes staged media no imported message attached. */
  async dropMedia(stage: StagedWhatsAppExport, paths: readonly string[]): Promise<void> {
    for (const path of paths) {
      await getStorageService()
        .deleteFile(path)
        .catch(error => logger.warn('[WhatsAppMigration] Failed to delete unused staged media', { stagedFileId: stage.stagedFileId, error: errorText(error) }));
    }
  }

  private async save(stage: StagedWhatsAppExport): Promise<void> {
    await redisService.getClient().set(recordKey(stage.stagedFileId), JSON.stringify(stage), 'EX', TTL_SECONDS);
  }

  private async dropLegacy(stagedFileId: string, gcsPath: unknown): Promise<void> {
    if (typeof gcsPath === 'string' && gcsPath) {
      await getStorageService()
        .deleteFile(gcsPath)
        .catch(error => logger.warn('[WhatsAppMigration] Failed to delete a staged archive', { stagedFileId, error: errorText(error) }));
    }
    await redisService.getClient().del(recordKey(stagedFileId));
  }
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const stagedWhatsAppExports = new StagedWhatsAppExports();
