import { AccessType } from '@xyne/shared';
import { api } from '@xyne/spec';
import { DatabaseClient } from '@/database/client';
import { repositories } from '@/database/repositories';
import {
  convertBlockNoteToMarkdown,
} from '@/services/canvasService';
import { logger } from '@/utils/logger';
import { ContractError, controller } from '@/framework/api';


/**
 * Typed routes (routes/knowledge.ts before): no req/res, same answers.
 *
 * GET /api/knowledge/documents
 * Get knowledge documents for the current project
 * 
 * Query params:
 * - projectId: string (required) - Filter by project
 * - repositoryUrl: string (optional) - Filter by repository
 * - limit: number (optional, default 50) - Max results
 * - offset: number (optional, default 0) - Pagination offset
 */
export const listDocuments = controller(api.knowledge.documents, async (input) => {
  try {
    const { projectId, repositoryUrl, limit = '50', offset = '0' } = input.query;
    const userId = input.user?.id;

    if (!userId) {
      throw new ContractError(401, { error: 'Unauthorized - user not authenticated' });
    }

    if (!projectId || typeof projectId !== 'string') {
      throw new ContractError(400, { error: 'projectId query parameter is required' });
    }

    const prisma = DatabaseClient.getInstance();

    const listProject = await prisma.project.findUnique({
      where: { id: projectId },
      select: { workspaceId: true },
    });
    if (!listProject || listProject.workspaceId !== input.user?.workspaceId) {
      throw new ContractError(404, { error: 'Project not found' });
    }

    const documents = await prisma.knowledgeDocument.findMany({
      where: {
        projectId,
        ...(repositoryUrl && typeof repositoryUrl === 'string' ? { repositoryUrl } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: parseInt(limit as string, 10),
      skip: parseInt(offset as string, 10),
    });

    const total = await prisma.knowledgeDocument.count({
      where: {
        projectId,
        ...(repositoryUrl && typeof repositoryUrl === 'string' ? { repositoryUrl } : {}),
      },
    });

    return {
      documents,
      total,
      limit: parseInt(limit as string, 10),
      offset: parseInt(offset as string, 10),
    };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[Knowledge] Error fetching documents:', error);
    throw new ContractError(500, {
      error: 'Failed to fetch knowledge documents',
      message: 'Internal server error',
    });
  }
});

/**
 * GET /api/knowledge/documents/:id
 * Get a specific knowledge document by ID
 */
export const getDocument = controller(api.knowledge.document, async (input) => {
  try {
    const { id } = input.params;
    const userId = input.user?.id;

    if (!userId) {
      throw new ContractError(401, { error: 'Unauthorized - user not authenticated' });
    }

    const prisma = DatabaseClient.getInstance();

    const document = await prisma.knowledgeDocument.findUnique({
      where: { id },
    });

    if (!document) {
      throw new ContractError(404, { error: 'Knowledge document not found' });
    }

    const docProject = await prisma.project.findUnique({
      where: { id: document.projectId },
      select: { workspaceId: true },
    });
    if (!docProject || docProject.workspaceId !== input.user?.workspaceId) {
      throw new ContractError(404, { error: 'Knowledge document not found' });
    }

    return document;
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[Knowledge] Error fetching document:', error);
    throw new ContractError(500, {
      error: 'Failed to fetch knowledge document',
      message: 'Internal server error',
    });
  }
});

/**
 * DELETE /api/knowledge/documents/:id
 * Delete a knowledge document
 */
export const deleteDocument = controller(api.knowledge.deleteDocument, async (input) => {
  try {
    const { id } = input.params;
    const userId = input.user?.id;

    if (!userId) {
      throw new ContractError(401, { error: 'Unauthorized - user not authenticated' });
    }

    const prisma = DatabaseClient.getInstance();

    // Check if document exists
    const document = await prisma.knowledgeDocument.findUnique({
      where: { id },
    });

    if (!document) {
      throw new ContractError(404, { error: 'Knowledge document not found' });
    }

    // KnowledgeDocument has no createdBy of its own, so project ownership is the
    // authorization anchor.
    const docProject = await prisma.project.findUnique({
      where: { id: document.projectId },
      select: { workspaceId: true, createdBy: true },
    });
    if (!docProject || docProject.workspaceId !== input.user?.workspaceId) {
      throw new ContractError(404, { error: 'Knowledge document not found' });
    }
    // Deletion is allowed for the project's creator or a projects-admin (there is no
    // project-membership model; project administration is the LISTPROJECTS admin resource).
    let canDelete = docProject.createdBy === userId;
    if (!canDelete) {
      const projectsResource = await repositories.resources.findByName('LISTPROJECTS');
      canDelete = !!projectsResource &&
        (await repositories.resourceAccess.hasAccess(userId, projectsResource.id, AccessType.ADMIN));
    }
    if (!canDelete) {
      throw new ContractError(403, { error: 'Only the project owner or a projects admin can delete knowledge documents' });
    }

    // Delete the document
    await prisma.knowledgeDocument.delete({
      where: { id },
    });

    logger.info(`[Knowledge] User ${userId} deleted document ${id}`);
    return { success: true, message: 'Document deleted successfully' };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[Knowledge] Error deleting document:', error);
    throw new ContractError(500, {
      error: 'Failed to delete knowledge document',
      message: 'Internal server error',
    });
  }
});

/**
 * POST /api/knowledge/convert
 * Convert BlockNote content to Markdown (utility endpoint)
 *
 * Request body:
 * - blocks: BlockNote JSON blocks array
 */
export const convertDocument = controller(api.knowledge.convert, async (input) => {
  try {
    const { blocks } = input.body;
    const userId = input.user?.id;

    if (!userId) {
      throw new ContractError(401, { error: 'Unauthorized - user not authenticated' });
    }

    if (!blocks || !Array.isArray(blocks)) {
      throw new ContractError(400, { error: 'blocks array is required' });
    }

    const markdown = await convertBlockNoteToMarkdown(blocks);

    return { markdown };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[Knowledge] Error converting to markdown:', error);
    throw new ContractError(500, {
      error: 'Failed to convert content',
      message: 'Internal server error',
    });
  }
});

