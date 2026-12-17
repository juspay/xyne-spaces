import Bull from 'bull';
import {
  AIProvisioningStatus as AIProvisioningStatusValue,
  AIProvisioningSubjectType,
} from '@xyne/shared';
import { config } from '@/config/env';
import { DatabaseClient } from '@/database/client';
import {
  getOldestActiveAiUserInWorkspace,
  provisionAiOrgInWorkspace,
  provisionAiUserInWorkspace,
  provisionAiWorkspaceById,
} from '@/bypassAcl/workerServices';
import { findWorkspacesWhere } from '@/bypassAcl/tenantUtils';
import {
  AI_PROVISIONING_JOB_NAME,
  AIProvisioningJobData,
  aiProvisioningQueue,
} from '@/queues/aiProvisioningQueue';
import { ClawSpacesSyncError } from '@/services/clawSpacesSyncClient';
import { LiteLLMProvisioningError } from '@/services/litellmProvisioningClient';
import { logger } from '@/utils/logger';

class AIProvisioningWorker {
  private prisma = DatabaseClient.getInstance();
  private started = false;

  async start(): Promise<void> {
    if (this.started) {
      return;
    }

    await aiProvisioningQueue.initialize();
    const queue = aiProvisioningQueue.getQueue();

    queue.process(AI_PROVISIONING_JOB_NAME, 1, async (job: Bull.Job<AIProvisioningJobData>) => {
      await this.processJob(job);
    });

    this.started = true;
    logger.info('[AI-PROVISIONING-WORKER] Started with concurrency 1');
  }

  async shutdown(): Promise<void> {
    if (!this.started) {
      return;
    }

    await aiProvisioningQueue.close();
    this.started = false;
    logger.info('[AI-PROVISIONING-WORKER] Shutdown complete');
  }

  private async processJob(job: Bull.Job<AIProvisioningJobData>): Promise<void> {
    const status = await this.prisma.aiProvisioningStatus.findUnique({
      where: { id: job.data.provisioningStatusId },
    });

    if (!status) {
      logger.warn(
        `[AI-PROVISIONING-WORKER] Status row not found for job ${job.id}: ${job.data.provisioningStatusId}`,
      );
      return;
    }

    if (status.status === AIProvisioningStatusValue.SUCCESS) {
      return;
    }

    const now = new Date();
    const attemptNumber = status.attempts + 1;
    await this.prisma.aiProvisioningStatus.update({
      where: { id: status.id },
      data: {
        status: AIProvisioningStatusValue.RUNNING,
        attempts: attemptNumber,
        lastAttemptedAt: now,
        updatedAt: now,
      },
    });

    try {
      await this.provisionSubject(status.subjectType, status.subjectId);

      await this.prisma.aiProvisioningStatus.update({
        where: { id: status.id },
        data: {
          status: AIProvisioningStatusValue.SUCCESS,
          lastError: null,
          updatedAt: new Date(),
        },
      });

      logger.info('[AI-PROVISIONING-WORKER] Provisioning succeeded', {
        subjectType: status.subjectType,
        subjectId: status.subjectId,
        provisioningStatusId: status.id,
      });
    } catch (error) {
      const retryable = this.isRetryable(error);
      const message = error instanceof Error ? error.message : String(error);
      const shouldRetry = retryable && attemptNumber < this.maxAttempts(job);

      await this.prisma.aiProvisioningStatus.update({
        where: { id: status.id },
        data: {
          status: shouldRetry
            ? AIProvisioningStatusValue.PENDING
            : AIProvisioningStatusValue.FAILED,
          lastError: message,
          updatedAt: new Date(),
        },
      });

      logger.error('[AI-PROVISIONING-WORKER] Provisioning failed', {
        subjectType: status.subjectType,
        subjectId: status.subjectId,
        provisioningStatusId: status.id,
        retryable,
        shouldRetry,
        attemptNumber,
        error: message,
      });

      if (shouldRetry) {
        throw error;
      }
    }
  }

  private async provisionSubject(subjectType: string, subjectId: string): Promise<void> {
    switch (subjectType) {
      case AIProvisioningSubjectType.ORG: {
        const [orgWorkspaceId] = await findWorkspacesWhere(
          ['Organization'],
          'ai provisioning (org): find a workspace of the org, one workspace at a time',
          'ai-provisioning',
          async () =>
            await this.prisma.organization.findUnique({
              where: { orgId: subjectId },
              select: { orgId: true },
            }),
        );
        if (!orgWorkspaceId) {
          throw new Error(`[AiProvisioning] No workspace found for org ${subjectId}`);
        }
        await provisionAiOrgInWorkspace(orgWorkspaceId, subjectId);
        return;
      }
      case AIProvisioningSubjectType.WORKSPACE:
        // The subject is the workspace itself: run inside it.
        await provisionAiWorkspaceById(subjectId);
        return;
      case AIProvisioningSubjectType.USER: {
        const memberWorkspaceIds = await findWorkspacesWhere(
          ['User'],
          'ai provisioning (user): find the workspaces where the org member has an active user',
          'ai-provisioning',
          async () =>
            await this.prisma.user.findFirst({
              where: { orgMemberId: subjectId, leftAt: null },
              select: { id: true },
            }),
        );
        // provisionUser takes the member's OLDEST active user: pick the workspace holding it.
        let oldest: { workspaceId: string; createdAt: Date } | null = null;
        for (const workspaceId of memberWorkspaceIds) {
          const user = await getOldestActiveAiUserInWorkspace(workspaceId, subjectId);
          if (user && (!oldest || user.createdAt < oldest.createdAt)) {
            oldest = { workspaceId, createdAt: user.createdAt };
          }
        }
        if (!oldest) {
          // Same behaviour as provisionUser when no active user exists: non-retryable error.
          throw new ClawSpacesSyncError(
            `No active workspace user found for AI provisioning org member: ${subjectId}`,
            { retryable: false },
          );
        }
        await provisionAiUserInWorkspace(oldest.workspaceId, subjectId);
        return;
      }
      default:
        throw new ClawSpacesSyncError(`Unknown AI provisioning subject type: ${subjectType}`, {
          retryable: false,
        });
    }
  }

  private isRetryable(error: unknown): boolean {
    if (error instanceof ClawSpacesSyncError) {
      return error.retryable;
    }
    if (error instanceof LiteLLMProvisioningError) {
      return error.retryable;
    }
    return true;
  }

  private maxAttempts(job: Bull.Job<AIProvisioningJobData>): number {
    return job.opts.attempts ?? config.aiProvisioning.queueAttempts;
  }
}

export const aiProvisioningWorker = new AIProvisioningWorker();
