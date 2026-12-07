import { isValidProjectCode, sanitizeProjectCode } from '@xyne/shared';
import { api } from '@xyne/spec';
import { db } from '@/database/client';
import { ProjectRepository } from '@/database/repositories/projectRepository';
import { ContractError, controller } from '@/framework/api';
import { vespaQueue } from '@/queues/vespaQueue';
import { logger } from '@/utils/logger';
import { projectSchema } from '@/vespa/src/types';
import { NAMESPACE } from '@/vespa/vespaConfig';

/** Creating a project (ProjectController before): no req/res, same rules and answers. */

const projectRepository = new ProjectRepository();

/** POST /projects: answers 201; indexes the project in the background. */
export const createProject = controller(api.projects.create, async (input, reply) => {
    reply.status(201);
  try {
    const { name, description, code } = input.body;
    const userId = input.user?.id;
    if (!userId) throw new ContractError(401, { error: 'Unauthorized' });
    const workspaceId = input.user!.workspaceId!;

    if (await projectRepository.checkDuplicateName(name.trim(), undefined, workspaceId)) {
      throw new ContractError(409, { error: `Project with name '${name.trim()}' already exists in this workspace` });
    }
    const sanitizedCode = sanitizeProjectCode(code);
    // At least 2 uppercase letters/numbers
    if (!isValidProjectCode(sanitizedCode)) {
      throw new ContractError(400, {
        error: 'Invalid project code',
        message: `Project code must be at least 2 uppercase letters/numbers (e.g., EU, PR, X2). Received: '${code}'`,
        sanitizedCode,
      });
    }
    const duplicateCheck = await projectRepository.checkDuplicateCodeWithInfo(sanitizedCode, undefined, workspaceId);
    if (duplicateCheck.exists) {
      throw new ContractError(409, {
        error: `Duplicate project code used by project ${duplicateCheck.existingProject?.name}`,
        message: `Project code '${sanitizedCode}' is already in use by project '${duplicateCheck.existingProject?.name}'`,
      });
    }
    const project = await projectRepository.create({
      name: name.trim(),
      description: description?.trim(),
      createdBy: userId,
      code: sanitizedCode,
      workspaceId,
    });
    // Queued in the background; the worker does the processing. A failure to queue is logged for a retry.
    vespaQueue
      .addJob({ schema: projectSchema, jobType: 'feed', docId: project.id, userId, workspaceId })
      .catch(async (error) => {
        logger.error('Error queuing Vespa job for project:', error);
        try {
          const vespaLogs = db.vespaInsertionLogs;
          if (vespaLogs) {
            await vespaLogs.create({
              data: {
                status: 'FAILED',
                type: 'INSERT',
                entityId: project.id,
                entityType: projectSchema,
                namespace: NAMESPACE,
                errorMessage: `Failed to enqueue Vespa job: ${error instanceof Error ? error.message : String(error)}`,
                errorDetails: JSON.stringify(error),
                userId,
                workspaceId,
                createdAt: new Date(),
              },
            });
          }
        } catch (dbError) {
          logger.error('Failed to log Vespa insertion error to database:', dbError);
        }
      });
    return {
      success: true as const,
      message: 'Project created successfully',
      project: {
        id: project.id,
        name: project.name,
        description: project.description,
        createdBy: project.createdBy,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
      },
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('Error creating project:', error);
    if (error instanceof Error && error.message.includes('already exists')) throw new ContractError(409, { error: error.message });
    throw new ContractError(500, { error: 'Internal server error' });
  }
});
