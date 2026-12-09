import { api, UnreadableString } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { logger } from '@/utils/logger';
import { stagingUpload, uploadedFiles } from '@/migration/whatsapp/uploads';
import { whatsAppBulkMigrationService, type StartWhatsAppBulkJobInput } from '@/services/whatsappBulkMigrationService';
import { stagedWhatsAppExports } from '@/services/whatsapp/stagedExports';
import { dedupeMappings, stagedExportAnswer } from '@/controllers/whatsappMigrationController';

const unreadableOrNull = (value: string | null): UnreadableString | null => (value === null ? null : UnreadableString.make(value));

function requireUniqueStagedFiles(jobs: readonly StartWhatsAppBulkJobInput[]): void {
  if (new Set(jobs.map(job => job.stagedFileId)).size !== jobs.length) {
    throw new ContractError(400, { error: 'Each job must reference a unique staged file' });
  }
}

export class WhatsAppBulkMigrationController {
  /** Stages an export's files (single and bulk imports alike): see the contract. */
  stage = controller(
    api.migration.whatsapp.bulkStage,
    { upload: stagingUpload, encryption: { resolveWorkspaceId: async req => req.user!.workspaceId } },
    async ({ body, files, user }) => {
      const chat = uploadedFiles(files, 'chat');
      const media = uploadedFiles(files, 'media');
      try {
        const uploaderUserId = user?.id;
        const workspaceId = user?.workspaceId;
        if (!uploaderUserId || !workspaceId) throw new ContractError(401, { error: 'Authenticated user required for WhatsApp staging' });

        const stage = await stagedWhatsAppExports.stage({
          workspaceId,
          uploaderUserId,
          stagedFileId: body.stagedFileId,
          names: body.names,
          chat: chat[0],
          media,
        });
        logger.info('[WhatsAppMigration] Export staged', { workspaceId, stagedFileId: stage.stagedFileId, mediaFiles: stage.media.length, uploadedMedia: media.length });
        const size = stage.chat.size + stage.media.reduce((sum, file) => sum + file.size, 0);
        return {
          success: true as const,
          data: { stagedFiles: [{ stagedFileId: stage.stagedFileId, originalName: unreadableOrNull(stage.originalName), gcsPath: stage.folder, size }] },
        };
      } catch (error) {
        return stagedExportAnswer(error, 'Failed to stage WhatsApp export');
      }
    },
  );

  /** Each staged chat's preview; a run whose every chat is read and resolves everyone may start. */
  preview = controller(api.migration.whatsapp.bulkPreview, async ({ body, user }) => {
    try {
      const workspaceId = user?.workspaceId;
      if (!workspaceId) throw new ContractError(401, { error: 'Authenticated workspace required for WhatsApp bulk preview' });
      requireUniqueStagedFiles(body.jobs);
      const mappings = dedupeMappings(body.mappings);
      if (mappings.length === 0) throw new ContractError(400, { error: 'Provide at least one mapping in textarea or CSV file' });

      const results = await whatsAppBulkMigrationService.previewBulkJobs({ workspaceId, jobs: body.jobs, mappings });
      await whatsAppBulkMigrationService.clearPreviewApproval({ workspaceId, jobs: body.jobs, mappings });
      if (results.every(result => result.status === 'ready' && result.preview?.unresolvedNames.length === 0)) {
        await whatsAppBulkMigrationService.recordPreviewApproval({ workspaceId, jobs: body.jobs, mappings });
      }
      return {
        success: true as const,
        data: { validationResults: results.map(result => ({ ...result, originalName: unreadableOrNull(result.originalName) })) },
      };
    } catch (error) {
      return stagedExportAnswer(error, 'Failed to preview WhatsApp bulk migration');
    }
  });

  start = controller(api.migration.whatsapp.bulkStart, async ({ body, user }) => {
    try {
      const actorUserId = user?.id;
      const workspaceId = user?.workspaceId;
      if (!actorUserId || !workspaceId) throw new ContractError(401, { error: 'Authenticated user required for WhatsApp bulk migration' });
      requireUniqueStagedFiles(body.jobs);
      const mappings = dedupeMappings(body.mappings);
      if (mappings.length === 0) throw new ContractError(400, { error: 'Provide at least one mapping in textarea or CSV file' });

      if (!(await whatsAppBulkMigrationService.hasPreviewApproval({ workspaceId, jobs: body.jobs, mappings }))) {
        throw new ContractError(400, { error: 'Preview this bulk migration again before starting. Preview approval is missing or outdated.' });
      }
      const started = await whatsAppBulkMigrationService.startBulkJobs({
        actorUserId,
        workspaceId,
        jobs: body.jobs,
        mappings,
        createMissingUsers: body.createMissingUsers !== false,
      });
      logger.info('[WhatsAppBulkMigration] Bulk migration started', { workspaceId, jobs: started.length });
      return { success: true as const, data: { jobs: started.map(job => ({ ...job, originalName: unreadableOrNull(job.originalName) })) } };
    } catch (error) {
      return stagedExportAnswer(error, 'Failed to start WhatsApp bulk migration');
    }
  });
}

/** The one instance the routes file places. */
export const whatsappBulkMigrationController = new WhatsAppBulkMigrationController();
