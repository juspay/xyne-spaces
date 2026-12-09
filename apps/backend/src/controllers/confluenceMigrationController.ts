import { randomUUID } from 'crypto';
import { api } from '@xyne/spec';
import { ContractError, controller } from '@/framework/api';
import { DatabaseClient } from '@/database/client';
import { logger } from '@/utils/logger';
import { confluenceMigrationPreviewService } from '@/services/confluenceMigrationPreviewService';
import {
  ConfluenceImportService,
  type ConfluenceImportConfig,
  type ConfluenceImportProgressUpdate,
  type ConfluenceSectionMapping,
} from '@/services/confluence/confluenceImportService';
import { confluenceMigrationProgressService } from '@/services/confluenceMigrationProgressService';
import { runWithContext } from '@/database/tenant/context';
import { runWithDekPassthrough } from '@/services/encryption';
import { DirectReadBlockedError, migrationGatewayEnabled } from '@/services/migrationGateway';

const db = DatabaseClient.getInstance();

/** Import bodies keep the 50 MB JSON limit the Express migration router had. */
const IMPORT_BODY = { bodyLimit: '50mb' };

export class ConfluenceMigrationController {
  preview = controller(api.migration.confluence.preview, IMPORT_BODY, async ({ body, user }) => {
    try {
      const { spaceKey, targetProjectId, projectId, targetChannelId, targetChannelName } = body as {
        spaceKey?: string;
        targetProjectId?: string;
        projectId?: string;
        targetChannelId?: string;
        targetChannelName?: string;
      };

      if (!spaceKey) {
        throw new ContractError(400, { error: 'spaceKey is required' });
      }

      const result = await confluenceMigrationPreviewService.preview({
        spaceKey,
        targetProjectId: targetProjectId || projectId,
        targetChannelId,
        targetChannelName,
        workspaceId: user?.workspaceId,
        sectionMappings: this.normalizeSectionMappings(body.sectionMappings),
      });

      return { success: true as const, data: result };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Confluence migration preview failed', error);
      throw new ContractError(500, {
        error: error instanceof Error ? error.message : 'Failed to preview Confluence migration',
      });
    }
  });

  execute = controller(api.migration.confluence.execute, IMPORT_BODY, async ({ body, user }) => {
    try {
      // Pages and attachments are still read directly (only the preview goes through the gateway).
      if (migrationGatewayEnabled()) {
        throw new ContractError(409, { error: new DirectReadBlockedError('Confluence import').message });
      }
      const { spaceKey, targetProjectId, projectId, targetChannelId, targetChannelName } = body as {
        spaceKey?: string;
        targetProjectId?: string;
        projectId?: string;
        targetChannelId?: string;
        targetChannelName?: string;
      };
      const resolvedProjectId = targetProjectId || projectId;

      if (!spaceKey) {
        throw new ContractError(400, { error: 'spaceKey is required' });
      }

      const actorUserId = user?.id;
      if (!actorUserId) {
        throw new ContractError(401, { error: 'Authenticated user required for Confluence migration' });
      }

      const input: ConfluenceImportConfig = {
        spaceKey,
        ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
        ...(typeof targetChannelId === 'string' ? { targetChannelId } : {}),
        ...(typeof targetChannelName === 'string' ? { targetChannelName } : {}),
        ...(typeof body.projectName === 'string' ? { projectName: body.projectName } : {}),
        ...(typeof body.projectCode === 'string' ? { projectCode: body.projectCode } : {}),
        ...(user?.workspaceId ? { workspaceId: user.workspaceId } : {}),
        actorUserId,
        sectionMappings: this.normalizeSectionMappings(body.sectionMappings),
        migrateAttachments: body.migrateAttachments !== false,
        createProjectIfMissing: body.createProjectIfMissing !== false,
        createDefaultChannel: body.createDefaultChannel !== false,
        defaultDestination: body.defaultDestination === 'projectFolder' ? 'projectFolder' : 'channelFolder',
        ...(typeof body.frontendBaseUrl === 'string' ? { frontendBaseUrl: body.frontendBaseUrl } : {}),
      };

      const jobId = randomUUID();
      await confluenceMigrationProgressService.createJob(jobId, input);

      // The import runs in the background; the answer goes out at once.
      void this.runMigrationJob(jobId, input);
      return { success: true as const, data: { jobId } };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Confluence migration execution failed', error);
      throw new ContractError(500, {
        error: error instanceof Error ? error.message : 'Failed to execute Confluence migration',
      });
    }
  });

  status = controller(api.migration.confluence.status, async ({ params }) => {
    try {
      const job = await confluenceMigrationProgressService.getJob(params.jobId);
      if (!job) {
        throw new ContractError(404, { error: 'Migration job not found' });
      }

      return { success: true as const, data: job };
    } catch (error) {
      if (error instanceof ContractError) throw error;
      logger.error('Confluence migration status fetch failed', error);
      throw new ContractError(500, {
        error: error instanceof Error ? error.message : 'Failed to fetch Confluence migration status',
      });
    }
  });

  history = controller(api.migration.confluence.history, async () => {
    try {
      // Canvas titles are encrypted: read as stored (DEK passthrough) and handed back unread; the
      // response step encrypts them for the caller. The backend never decrypts them. Awaited
      // inside the passthrough scope: a Prisma query runs when first awaited.
      const canvases = await runWithDekPassthrough(async () => await db.canvas.findMany({
        where: {
          metadata: {
            path: ['externalSourceType'],
            equals: 'confluence',
          },
        },
        select: {
          id: true,
          title: true,
          projectId: true,
          channelId: true,
          folderId: true,
          metadata: true,
          updatedAt: true,
        },
        orderBy: { updatedAt: 'desc' },
        take: 500,
      }));

      return {
        success: true as const,
        data: canvases.map(canvas => {
          const metadata = this.asRecord(canvas.metadata);
          const confluence = this.asRecord(metadata.confluence);
          return {
            canvasId: canvas.id,
            title: canvas.title,
            projectId: canvas.projectId,
            channelId: canvas.channelId,
            folderId: canvas.folderId,
            spaceKey: confluence.spaceKey || null,
            confluencePageId: metadata.externalSourceId || confluence.pageId || null,
            externalSourceUrl: metadata.externalSourceUrl || null,
            lastImportedAt: metadata.lastImportedAt || confluence.importedAt || null,
            updatedAt: canvas.updatedAt.toISOString(),
          };
        }),
      };
    } catch (error) {
      logger.error('Confluence migration history fetch failed', error);
      throw new ContractError(500, {
        error: error instanceof Error ? error.message : 'Failed to fetch Confluence migration history',
      });
    }
  });

  private async runMigrationJob(jobId: string, input: ConfluenceImportConfig): Promise<void> {
    // Fire-and-forget background job detached from the HTTP request (no req.user), so open an
    // explicit tenant scope from the import's TARGET workspace so the workspaceId stamper fills
    // the canvases (and other rows) this job writes downstream. Resolve the workspaceId the same
    // way importSpace does: prefer the config's workspaceId, else the actor user's workspace.
    const resolvedWorkspaceId =
      input.workspaceId ||
      (await db.user.findUnique({
        where: { id: input.actorUserId },
        select: { workspaceId: true },
      }))?.workspaceId ||
      undefined;

    const job = async (): Promise<void> => {
      try {
        await confluenceMigrationProgressService.patchJob(jobId, {
          status: 'running',
          currentStep: 'starting',
          currentPageTitle: null,
        });

        const result = await new ConfluenceImportService().importSpace(
          input,
          async (update: ConfluenceImportProgressUpdate) => {
            await this.handleProgressUpdate(jobId, update);
          },
        );

        await confluenceMigrationProgressService.patchJob(jobId, {
          status: 'completed',
          currentStep: 'completed',
          currentPageTitle: null,
          completedAt: new Date().toISOString(),
          result,
          targetProjectId: result.projectId,
          ...(result.defaultChannelId ? { targetChannelId: result.defaultChannelId } : {}),
          warnings: result.warnings,
          unresolvedUsers: result.unresolvedUsers,
          pageResults: result.pageResults,
          totalPages: result.totalPages,
          processedPages: result.pageResults.length,
          createdCanvases: result.createdCanvases,
          updatedCanvases: result.updatedCanvases,
          createdFolders: result.createdFolders,
          reusedFolders: result.reusedFolders,
          migratedAttachments: result.migratedAttachments,
          reusedAttachments: result.reusedAttachments,
          failedAttachments: result.failedAttachments,
          containerPagesWithContent: result.containerPagesWithContent,
          containerCanvasesCreated: result.containerCanvasesCreated,
          containerCanvasesUpdated: result.containerCanvasesUpdated,
        });
      } catch (error) {
        logger.error('[ConfluenceMigration] Background migration job failed', error, { jobId });
        await confluenceMigrationProgressService.patchJob(jobId, {
          status: 'failed',
          currentStep: 'failed',
          completedAt: new Date().toISOString(),
          errorMessage: error instanceof Error ? error.message : 'Unknown migration error',
        });
      }
    };

    if (resolvedWorkspaceId) {
      await runWithContext({ userId: input.actorUserId, workspaceId: resolvedWorkspaceId }, job);
    } else {
      // No workspace resolvable (importSpace will throw its own "could not resolve workspace"
      // error): run unwrapped rather than stamping an empty/placeholder workspaceId.
      await job();
    }
  }

  private async handleProgressUpdate(
    jobId: string,
    update: ConfluenceImportProgressUpdate,
  ): Promise<void> {
    await confluenceMigrationProgressService.patchJob(jobId, {
      status: 'running',
      totalPages: update.totalPages,
      processedPages: update.processedPages,
      createdCanvases: update.createdCanvases,
      updatedCanvases: update.updatedCanvases,
      createdFolders: update.createdFolders,
      reusedFolders: update.reusedFolders,
      migratedAttachments: update.migratedAttachments,
      reusedAttachments: update.reusedAttachments,
      failedAttachments: update.failedAttachments,
      containerPagesWithContent: update.containerPagesWithContent,
      containerCanvasesCreated: update.containerCanvasesCreated,
      containerCanvasesUpdated: update.containerCanvasesUpdated,
      currentPageTitle: update.currentPageTitle || null,
      currentStep: update.currentStep,
      warnings: update.warnings,
      unresolvedUsers: update.unresolvedUsers,
    });

    if (update.pageResult) {
      await confluenceMigrationProgressService.upsertPageResult(jobId, update.pageResult);
    }
  }

  private normalizeSectionMappings(value: unknown): Record<string, ConfluenceSectionMapping> | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return undefined;
    }

    const mappings: Record<string, ConfluenceSectionMapping> = {};
    for (const [sectionTitle, rawMapping] of Object.entries(value as Record<string, unknown>)) {
      if (!rawMapping || typeof rawMapping !== 'object' || Array.isArray(rawMapping)) {
        continue;
      }

      const mapping = rawMapping as Record<string, unknown>;
      if (mapping.type === 'channel') {
        mappings[sectionTitle] = {
          type: 'channel',
          ...(typeof mapping.channelId === 'string' ? { channelId: mapping.channelId } : {}),
          ...(typeof mapping.channelName === 'string' ? { channelName: mapping.channelName } : {}),
        };
      } else if (mapping.type === 'channelFolder') {
        mappings[sectionTitle] = {
          type: 'channelFolder',
          ...(typeof mapping.channelId === 'string' ? { channelId: mapping.channelId } : {}),
        };
      } else if (mapping.type === 'projectFolder') {
        mappings[sectionTitle] = { type: 'projectFolder' };
      }
    }

    return Object.keys(mappings).length > 0 ? mappings : undefined;
  }

  private asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : {};
  }
}

/** The one instance the routes file places (its controllers use the class's private helpers). */
export const confluenceMigrationController = new ConfluenceMigrationController();
