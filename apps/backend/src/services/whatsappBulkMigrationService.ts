import { createHash, randomUUID } from 'crypto';
import { DatabaseClient } from '@/database/client';
import { logger } from '@/utils/logger';
import { redisService } from '@/services/redisService';
import { whatsAppMigrationProgressService } from '@/services/whatsappMigrationProgressService';
import { whatsAppMigrationService, type WhatsAppStagedPreview } from '@/services/whatsappMigrationService';
import { stagedWhatsAppExports, StagedExportError, type StagedWhatsAppExport } from '@/services/whatsapp/stagedExports';
import type { WhatsAppNameEmailMapping } from '@/services/whatsapp/userResolver';

const db = DatabaseClient.getInstance();

export interface StartWhatsAppBulkJobInput {
  stagedFileId: string;
  targetChannelId: string;
}

export interface StartedWhatsAppBulkJob extends StartWhatsAppBulkJobInput {
  jobId: string;
  /** The archive's name as stored: encrypted. */
  originalName: string | null;
}

export type WhatsAppBulkJobValidationResult = StartWhatsAppBulkJobInput & { originalName: string | null } & WhatsAppStagedPreview;

class WhatsAppBulkMigrationService {
  private static readonly PREVIEW_APPROVAL_TTL_SECONDS = 60 * 60 * 24;

  private buildPreviewApprovalPayload(jobs: StartWhatsAppBulkJobInput[], mappings: WhatsAppNameEmailMapping[]): string {
    const normalizedJobs = [...jobs]
      .map(job => ({ stagedFileId: job.stagedFileId.trim(), targetChannelId: job.targetChannelId.trim() }))
      .sort((a, b) => a.stagedFileId.localeCompare(b.stagedFileId));
    const normalizedMappings = [...mappings]
      .map(mapping => ({ whatsappName: mapping.whatsappName.trim(), email: mapping.email.trim().toLowerCase() }))
      .sort((a, b) => a.whatsappName.localeCompare(b.whatsappName) || a.email.localeCompare(b.email));
    return JSON.stringify({ jobs: normalizedJobs, mappings: normalizedMappings });
  }

  private buildPreviewApprovalKey(workspaceId: string, jobs: StartWhatsAppBulkJobInput[], mappings: WhatsAppNameEmailMapping[]): string {
    const fingerprint = createHash('sha256').update(this.buildPreviewApprovalPayload(jobs, mappings)).digest('hex');
    return `whatsapp:bulk:preview-approved:${workspaceId}:${fingerprint}`;
  }

  async recordPreviewApproval(params: { workspaceId: string; jobs: StartWhatsAppBulkJobInput[]; mappings: WhatsAppNameEmailMapping[] }): Promise<void> {
    const key = this.buildPreviewApprovalKey(params.workspaceId, params.jobs, params.mappings);
    const value = JSON.stringify({ approvedAt: new Date().toISOString(), stagedFileIds: params.jobs.map(job => job.stagedFileId) });
    await redisService.getClient().set(key, value, 'EX', WhatsAppBulkMigrationService.PREVIEW_APPROVAL_TTL_SECONDS);
  }

  async hasPreviewApproval(params: { workspaceId: string; jobs: StartWhatsAppBulkJobInput[]; mappings: WhatsAppNameEmailMapping[] }): Promise<boolean> {
    const key = this.buildPreviewApprovalKey(params.workspaceId, params.jobs, params.mappings);
    return Boolean(await redisService.getClient().get(key));
  }

  async clearPreviewApproval(params: { workspaceId: string; jobs: StartWhatsAppBulkJobInput[]; mappings: WhatsAppNameEmailMapping[] }): Promise<void> {
    await redisService.getClient().del(this.buildPreviewApprovalKey(params.workspaceId, params.jobs, params.mappings));
  }

  /** Each job's staged export, once its target channel is checked to be in the workspace. */
  async validateJobs(workspaceId: string, jobs: StartWhatsAppBulkJobInput[]): Promise<StagedWhatsAppExport[]> {
    const stages: StagedWhatsAppExport[] = [];
    for (const job of jobs) {
      const stage = await stagedWhatsAppExports.require(job.stagedFileId, workspaceId);
      const channel = await db.channel.findUnique({ where: { id: job.targetChannelId }, select: { workspaceId: true } });
      if (!channel || channel.workspaceId !== workspaceId) {
        throw new StagedExportError(400, `Target channel not found in your workspace for staged file ${job.stagedFileId}`);
      }
      stages.push(stage);
    }
    return stages;
  }

  /** Each job's preview, as a single import's preview answers it (reading its chat on the first call). */
  async previewBulkJobs(params: {
    workspaceId: string;
    jobs: StartWhatsAppBulkJobInput[];
    mappings: WhatsAppNameEmailMapping[];
  }): Promise<WhatsAppBulkJobValidationResult[]> {
    const stages = await this.validateJobs(params.workspaceId, params.jobs);
    const results: WhatsAppBulkJobValidationResult[] = [];
    for (const [index, job] of params.jobs.entries()) {
      const preview = await whatsAppMigrationService.preview({ stagedFileId: job.stagedFileId, workspaceId: params.workspaceId, mappings: params.mappings });
      results.push({ ...job, originalName: stages[index]!.originalName, ...preview });
    }
    return results;
  }

  /** Starts each job's import, one after another in the background. */
  async startBulkJobs(params: {
    actorUserId: string;
    workspaceId: string;
    jobs: StartWhatsAppBulkJobInput[];
    mappings: WhatsAppNameEmailMapping[];
    createMissingUsers: boolean;
  }): Promise<StartedWhatsAppBulkJob[]> {
    const stages = await this.validateJobs(params.workspaceId, params.jobs);
    const started: StartedWhatsAppBulkJob[] = [];
    for (const [index, job] of params.jobs.entries()) {
      const stage = stages[index]!;
      const jobId = randomUUID();
      await whatsAppMigrationProgressService.createJob(jobId, { targetChannelId: job.targetChannelId, chatName: stage.chatName });
      started.push({ ...job, jobId, originalName: stage.originalName });
    }

    void (async () => {
      for (const job of started) {
        await whatsAppMigrationService
          .execute(job.jobId, {
            stagedFileId: job.stagedFileId,
            targetChannelId: job.targetChannelId,
            mappings: params.mappings,
            actorUserId: params.actorUserId,
            workspaceId: params.workspaceId,
            createMissingUsers: params.createMissingUsers,
          })
          .catch(error => logger.error('[WhatsAppBulkMigration] Bulk execution failed for job', error, { jobId: job.jobId, stagedFileId: job.stagedFileId }));
      }
    })();

    return started;
  }
}

export const whatsAppBulkMigrationService = new WhatsAppBulkMigrationService();
