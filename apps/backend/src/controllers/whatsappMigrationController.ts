import { randomUUID } from 'crypto';
import { readFile, rm } from 'fs/promises';
import { api } from '@xyne/shared';
import { ContractError, controller } from '@/framework/api';
import { DatabaseClient } from '@/database/client';
import { logger } from '@/utils/logger';
import {
  whatsAppMigrationService,
  type WhatsAppMigrationExecuteInput,
} from '@/services/whatsappMigrationService';
import { whatsAppMigrationProgressService } from '@/services/whatsappMigrationProgressService';
import type { WhatsAppNameEmailMapping } from '@/services/whatsapp/userResolver';
import { chatArchiveUpload, uploadedFile } from '@/migration/whatsapp/uploads';

const db = DatabaseClient.getInstance();

async function cleanupUploadedArchive(file?: Express.Multer.File): Promise<void> {
  if (!file?.path) return;
  await rm(file.path, { force: true }).catch(() => undefined);
}

async function cleanupUploadedFiles(files: Array<Express.Multer.File | undefined>): Promise<void> {
  await Promise.all(files.map(file => cleanupUploadedArchive(file)));
}

function parseMappings(rawMappings: unknown): WhatsAppNameEmailMapping[] {
  if (Array.isArray(rawMappings)) {
    return rawMappings
      .filter((value): value is Record<string, unknown> => typeof value === 'object' && value !== null)
      .map(value => ({
        whatsappName: String(value.whatsappName || '').trim(),
        email: String(value.email || '').trim().toLowerCase(),
      }))
      .filter(mapping => Boolean(mapping.whatsappName) && Boolean(mapping.email));
  }

  if (typeof rawMappings === 'string' && rawMappings.trim()) {
    try {
      const parsed = JSON.parse(rawMappings) as unknown;
      return parseMappings(parsed);
    } catch (error) {
      logger.warn('[WhatsAppMigration] Invalid mapping JSON payload', {
        error: error instanceof Error ? error.message : String(error),
      });
      throw new Error('Invalid mappingJson payload');
    }
  }

  return [];
}

function parseCsvLine(line: string): string[] {
  const values: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    const next = line[index + 1];

    if (char === '"') {
      if (inQuotes && next === '"') {
        current += '"';
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (char === ',' && !inQuotes) {
      values.push(current.trim());
      current = '';
      continue;
    }

    current += char;
  }

  values.push(current.trim());
  return values;
}

function parseMappingCsvContent(content: string): WhatsAppNameEmailMapping[] {
  return content
    .split(/\r?\n/g)
    .map(line => line.trim())
    .filter(Boolean)
    .map((line, index) => {
      const [first = '', second = ''] = parseCsvLine(line);
      const isHeader =
        index === 0 &&
        /name/i.test(first) &&
        /email/i.test(second);
      if (isHeader) return null;
      return {
        whatsappName: first,
        email: second.toLowerCase(),
      };
    })
    .filter((mapping): mapping is WhatsAppNameEmailMapping =>
      Boolean(mapping?.whatsappName) && Boolean(mapping?.email),
    );
}

/** The name → email mappings of a request: from its body (`mappingJson` or `mappings`) and its mapping file, deduplicated by name. */
async function parseMappingsFromUpload(
  body: Record<string, unknown>,
  mappingFile: Express.Multer.File | undefined,
): Promise<WhatsAppNameEmailMapping[]> {
  const bodyMappings = parseMappings(body.mappingJson ?? body.mappings);
  if (!mappingFile?.path) {
    return bodyMappings;
  }

  const mappingFileContent = await readFile(mappingFile.path, 'utf8');
  const fileMappings = parseMappingCsvContent(mappingFileContent);
  const mergedMappings = [...bodyMappings, ...fileMappings];
  const dedupedMappings = new Map<string, WhatsAppNameEmailMapping>();

  for (const mapping of mergedMappings) {
    dedupedMappings.set(mapping.whatsappName.trim().toLowerCase(), {
      whatsappName: mapping.whatsappName.trim(),
      email: mapping.email.trim().toLowerCase(),
    });
  }

  return [...dedupedMappings.values()];
}

export class WhatsAppMigrationController {
  listSources = controller(api.migration.whatsapp.sources, async ({ query, user }) => {
    try {
      const workspaceId = user?.workspaceId;
      const targetChannelId = String(query.targetChannelId || '').trim();

      if (!workspaceId) throw new ContractError(401, { error: 'Authenticated workspace required' });
      if (!targetChannelId) throw new ContractError(400, { error: 'targetChannelId is required' });

      logger.info('[WhatsAppMigration] List sources requested', {
        workspaceId,
        targetChannelId,
      });

      const sources = await whatsAppMigrationService.listImportSources({
        workspaceId,
        targetChannelId,
      });

      logger.info('[WhatsAppMigration] List sources completed', {
        workspaceId,
        targetChannelId,
        sourceCount: sources.length,
      });

      return { success: true as const, data: sources };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('WhatsApp migration sources fetch failed', error);
      throw new ContractError(500, {
        error: error instanceof Error ? error.message : 'Failed to fetch WhatsApp import sources',
      });
    }
  });

  preview = controller(api.migration.whatsapp.preview, { upload: chatArchiveUpload }, async ({ body, files, user }) => {
    const archive = uploadedFile(files, 'archive');
    const mappingFile = uploadedFile(files, 'mappingFile');
    try {
      if (!archive) {
        throw new ContractError(400, { error: 'archive zip file is required' });
      }

      const workspaceId = user?.workspaceId;
      if (!workspaceId) {
        throw new ContractError(401, { error: 'Authenticated workspace required for WhatsApp preview' });
      }

      const mappings = await parseMappingsFromUpload(body, mappingFile);
      logger.info('[WhatsAppMigration] Preview requested', {
        workspaceId,
        archiveOriginalName: archive.originalname,
        archiveSize: archive.size,
        mappingCount: mappings.length,
        hasMappingFile: Boolean(mappingFile),
      });
      const result = await whatsAppMigrationService.preview({
        archivePath: archive.path,
        archiveOriginalName: archive.originalname,
        workspaceId,
        mappings,
      });

      logger.info('[WhatsAppMigration] Preview completed', {
        workspaceId,
        archiveOriginalName: archive.originalname,
        chatName: result.chatName,
        messageCount: result.messageCount,
        mediaReferenceCount: result.mediaReferenceCount,
        unresolvedCount: result.unresolvedNames.length,
        warningCount: result.warnings.length,
      });

      return { success: true as const, data: result };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('WhatsApp migration preview failed', error);
      throw new ContractError(500, {
        error: error instanceof Error ? error.message : 'Failed to preview WhatsApp migration',
      });
    } finally {
      await cleanupUploadedFiles([archive, mappingFile]);
    }
  });

  execute = controller(api.migration.whatsapp.execute, { upload: chatArchiveUpload }, async ({ body, files, user }) => {
    const archive = uploadedFile(files, 'archive');
    const mappingFile = uploadedFile(files, 'mappingFile');
    try {
      if (!archive) {
        throw new ContractError(400, { error: 'archive zip file is required' });
      }

      const actorUserId = user?.id;
      const workspaceId = user?.workspaceId;
      if (!actorUserId || !workspaceId) {
        await cleanupUploadedFiles([archive, mappingFile]);
        throw new ContractError(401, { error: 'Authenticated user required for WhatsApp migration' });
      }

      const { targetChannelId } = body as { targetChannelId?: string };

      if (!targetChannelId) {
        await cleanupUploadedFiles([archive, mappingFile]);
        throw new ContractError(400, { error: 'targetChannelId is required' });
      }

      // Resolves the target channel by workspace, not by the caller's own membership — the
      // workspace comparison below is the check that decides access.
      const channel = await db.channel.findUnique({
          where: { id: targetChannelId },
          select: { id: true, projectId: true, workspaceId: true, scopeType: true },
        });
      if (!channel) {
        await cleanupUploadedFiles([archive, mappingFile]);
        throw new ContractError(404, { error: 'Target channel not found' });
      }
      if (channel.workspaceId !== workspaceId) {
        await cleanupUploadedFiles([archive, mappingFile]);
        throw new ContractError(403, { error: 'Target channel does not belong to your workspace' });
      }

      const mappings = await parseMappingsFromUpload(body, mappingFile);
      if (mappings.length === 0) {
        await cleanupUploadedFiles([archive, mappingFile]);
        throw new ContractError(400, { error: 'Provide at least one mapping in textarea or CSV file' });
      }

      const jobId = randomUUID();
      await whatsAppMigrationProgressService.createJob(jobId, {
        targetChannelId,
        chatName: null,
      });

      const input: WhatsAppMigrationExecuteInput = {
        archivePath: archive.path,
        archiveOriginalName: archive.originalname,
        targetChannelId,
        mappings,
        actorUserId,
        workspaceId,
        createMissingUsers: body.createMissingUsers !== 'false' && body.createMissingUsers !== false,
      };

      logger.info('[WhatsAppMigration] Execute requested', {
        jobId,
        actorUserId,
        workspaceId,
        targetChannelId,
        archiveOriginalName: archive.originalname,
        archiveSize: archive.size,
        mappingCount: mappings.length,
        hasMappingFile: Boolean(mappingFile),
      });

      // The import runs in the background; the answer goes out at once.
      void Promise.resolve()
        .then(async () => {
          await whatsAppMigrationService.execute(jobId, input);
        })
        .catch(dispatchError => {
          logger.error('[WhatsAppMigration] Background execute dispatch failed', dispatchError, {
            jobId,
          });
        });

      return { success: true as const, data: { jobId } };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      await cleanupUploadedFiles([archive, mappingFile]);
      logger.error('WhatsApp migration execute failed', error);
      throw new ContractError(500, {
        error: error instanceof Error ? error.message : 'Failed to execute WhatsApp migration',
      });
    }
  });

  status = controller(api.migration.whatsapp.status, async ({ params }) => {
    try {
      const job = await whatsAppMigrationProgressService.getJob(params.jobId);
      if (!job) throw new ContractError(404, { error: 'Migration job not found' });

      return { success: true as const, data: job };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('WhatsApp migration status fetch failed', error);
      throw new ContractError(500, {
        error: error instanceof Error ? error.message : 'Failed to fetch WhatsApp migration status',
      });
    }
  });

  purgeImport = controller(api.migration.whatsapp.purge, async ({ body, user }) => {
    try {
      const actorUserId = user?.id;
      const workspaceId = user?.workspaceId;
      if (!actorUserId || !workspaceId) throw new ContractError(401, { error: 'Authenticated user required' });

      const { externalSourceId, targetChannelId, dryRun } = body as {
        externalSourceId?: string;
        targetChannelId?: string;
        dryRun?: boolean;
      };

      if (!externalSourceId || !targetChannelId) {
        throw new ContractError(400, { error: 'externalSourceId and targetChannelId are required' });
      }

      const isDryRun = dryRun !== false && (dryRun as unknown) !== 'false';

      logger.info('[WhatsAppMigration] Purge requested', {
        actorUserId,
        workspaceId,
        targetChannelId,
        externalSourceId,
        dryRun: isDryRun,
      });

      const result = await whatsAppMigrationService.purgeImport({
        workspaceId,
        actorUserId,
        targetChannelId,
        externalSourceId,
        dryRun: isDryRun,
      });

      logger.info('[WhatsAppMigration] Purge completed', {
        actorUserId,
        targetChannelId,
        externalSourceId,
        dryRun: isDryRun,
        importedMessageCount: result.stats.importedMessageCount,
        attachmentCount: result.stats.attachmentCount,
        result: result.result || null,
      });

      return { success: true as const, data: result };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('WhatsApp migration purge failed', error);
      throw new ContractError(500, {
        error: error instanceof Error ? error.message : 'Failed to purge WhatsApp import',
      });
    }
  });
}

export const whatsappMigrationController = new WhatsAppMigrationController();
