import { randomUUID } from 'crypto';
import { api, UnreadableString } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { DatabaseClient } from '@/database/client';
import { logger } from '@/utils/logger';
import { whatsAppMigrationService } from '@/services/whatsappMigrationService';
import { whatsAppMigrationProgressService } from '@/services/whatsappMigrationProgressService';
import { StagedExportError } from '@/services/whatsapp/stagedExports';
import type { WhatsAppNameEmailMapping } from '@/services/whatsapp/userResolver';

const db = DatabaseClient.getInstance();

const unreadableOrNull = (value: string | null): UnreadableString | null => (value === null ? null : UnreadableString.make(value));

/** The mapping with one entry per name (the last wins), as the import reads it. */
export function dedupeMappings(mappings: readonly WhatsAppNameEmailMapping[]): WhatsAppNameEmailMapping[] {
  const byName = new Map<string, WhatsAppNameEmailMapping>();
  for (const mapping of mappings) byName.set(mapping.whatsappName.trim().toLowerCase(), mapping);
  return [...byName.values()];
}

/** A staged-export problem as the client's answer; anything else is the route's 500. */
export function stagedExportAnswer(error: unknown, fallback: string): never {
  if (error instanceof ContractError) throw error;
  if (error instanceof StagedExportError) throw new ContractError(error.status, { error: error.message });
  logger.error(fallback, error);
  throw new ContractError(500, { error: error instanceof Error ? error.message : fallback });
}

export class WhatsAppMigrationController {
  listSources = controller(api.migration.whatsapp.sources, async ({ query, user }) => {
    try {
      const workspaceId = user?.workspaceId;
      const targetChannelId = String(query.targetChannelId || '').trim();
      if (!workspaceId) throw new ContractError(401, { error: 'Authenticated workspace required' });
      if (!targetChannelId) throw new ContractError(400, { error: 'targetChannelId is required' });

      const sources = await whatsAppMigrationService.listImportSources({ workspaceId, targetChannelId });
      return { success: true as const, data: sources.map(source => ({ ...source, chatName: unreadableOrNull(source.chatName) })) };
    } catch (error) {
      return stagedExportAnswer(error, 'Failed to fetch WhatsApp import sources');
    }
  });

  preview = controller(api.migration.whatsapp.preview, async ({ body, user }) => {
    try {
      const workspaceId = user?.workspaceId;
      if (!workspaceId) throw new ContractError(401, { error: 'Authenticated workspace required for WhatsApp preview' });
      const result = await whatsAppMigrationService.preview({ stagedFileId: body.stagedFileId, workspaceId, mappings: dedupeMappings(body.mappings) });
      logger.info('[WhatsAppMigration] Preview requested', { workspaceId, stagedFileId: body.stagedFileId, status: result.status, mappingCount: body.mappings.length });
      return { success: true as const, data: result };
    } catch (error) {
      return stagedExportAnswer(error, 'Failed to preview WhatsApp migration');
    }
  });

  execute = controller(api.migration.whatsapp.execute, async ({ body, user }) => {
    try {
      const actorUserId = user?.id;
      const workspaceId = user?.workspaceId;
      if (!actorUserId || !workspaceId) throw new ContractError(401, { error: 'Authenticated user required for WhatsApp migration' });

      // Resolves the target channel by workspace, not by the caller's own membership — the
      // workspace comparison below is the check that decides access.
      const channel = await db.channel.findUnique({ where: { id: body.targetChannelId }, select: { id: true, workspaceId: true } });
      if (!channel) throw new ContractError(404, { error: 'Target channel not found' });
      if (channel.workspaceId !== workspaceId) throw new ContractError(403, { error: 'Target channel does not belong to your workspace' });

      const mappings = dedupeMappings(body.mappings);
      if (mappings.length === 0) throw new ContractError(400, { error: 'Provide at least one mapping in textarea or CSV file' });

      const jobId = randomUUID();
      await whatsAppMigrationProgressService.createJob(jobId, { targetChannelId: body.targetChannelId });
      logger.info('[WhatsAppMigration] Execute requested', { jobId, actorUserId, workspaceId, targetChannelId: body.targetChannelId, stagedFileId: body.stagedFileId });

      // The import runs in the background; the answer goes out at once.
      void whatsAppMigrationService
        .execute(jobId, {
          stagedFileId: body.stagedFileId,
          targetChannelId: body.targetChannelId,
          mappings,
          actorUserId,
          workspaceId,
          createMissingUsers: body.createMissingUsers,
        })
        .catch(error => logger.error('[WhatsAppMigration] Background execute dispatch failed', error, { jobId }));

      return { success: true as const, data: { jobId } };
    } catch (error) {
      return stagedExportAnswer(error, 'Failed to start WhatsApp migration');
    }
  });

  status = controller(api.migration.whatsapp.status, async ({ params }) => {
    try {
      const job = await whatsAppMigrationProgressService.getJob(params.jobId);
      if (!job) throw new ContractError(404, { error: 'Migration job not found' });
      return { success: true as const, data: { ...job, chatName: unreadableOrNull(job.chatName) } };
    } catch (error) {
      return stagedExportAnswer(error, 'Failed to fetch WhatsApp migration status');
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
      logger.info('[WhatsAppMigration] Purge requested', { actorUserId, workspaceId, targetChannelId, externalSourceId, dryRun: isDryRun });
      const result = await whatsAppMigrationService.purgeImport({
        workspaceId,
        actorUserId,
        targetChannelId,
        externalSourceId,
        dryRun: isDryRun,
      });
      return { success: true as const, data: result };
    } catch (error) {
      return stagedExportAnswer(error, 'Failed to purge WhatsApp import');
    }
  });
}

export const whatsappMigrationController = new WhatsAppMigrationController();
