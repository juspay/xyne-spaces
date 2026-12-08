import { AccessType } from '@xyne/shared';
import {
  api,
  memoryDeleteSessionsBodySchema,
  memoryReplaceSessionBodySchema,
  memorySearchBodySchema,
  memoryUpdateBodySchema,
} from '@xyne/spec';
import type { z } from 'zod';
import { ContractError, controller } from '@/framework/api';
import { resourceAccess } from '@/framework/dashboardAccess';
import { memoryController, type MemoryAnswer } from '@/controllers/memoryController';
import { DatabaseClient } from '@/database/client';
import { deleteMemory, getMemoryById, searchMemory, updateMemory } from '@/services/memoryService';
import { sessionHistoryService } from '@/services/sessionHistory/sessionHistoryService';
import { vespaKnowledgeIngestionService } from '@/services/vespaKnowledgeIngestionService';
import type { VespaMemoryDocument } from '@/vespa/src/types';
import { MemoryScope } from '@/vespa/src/types';
import { logger } from '@/utils/logger';

/**
 * The memory routes (/memory/...) on the typed framework: same answers as the Express handlers
 * they replace (memoryController, and documentController, now removed). Claw's typed
 * /memory/claw/search shares searchFor; /memory/claw/index (Express) shares indexFor.
 */

/** The admin routes' check, as `authorize('MEMORY', AccessType.ADMIN)` did. */
const memoryAdmin = { memory: resourceAccess('MEMORY', AccessType.ADMIN) };

/** The body checked as validateZod did: its 400 names every issue. */
function checkBody<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const result = schema.safeParse(body);
  if (!result.success) {
    const errorMessage = result.error.issues.map((err) => `${err.path.join('.')}: ${err.message}`).join(', ');
    throw new ContractError(400, { success: false, error: `Validation error: ${errorMessage}`, timestamp: new Date().toISOString() });
  }
  return result.data;
}

/** A 2xx answer's body, or its refusal thrown. */
function answered(answer: MemoryAnswer): MemoryAnswer['body'] {
  if (answer.status >= 400) throw new ContractError(answer.status, { ...answer.body, error: answer.body.error ?? '' });
  return answer.body;
}

/** The 500 the handlers answer when something fails. */
function failure(error: unknown, logMessage: string, message: string, withStack = true): ContractError {
  if (error instanceof ContractError) return error;
  logger.error(logMessage, {
    error: error instanceof Error ? error.message : 'Unknown error',
    ...(withStack ? { stack: error instanceof Error ? error.stack : undefined } : {}),
  });
  return new ContractError(500, {
    success: false,
    error: message,
    message: error instanceof Error ? error.message : 'Unknown error',
  });
}

/** POST /memory/search: MemoryController.searchFor, shared with Claw's POST /memory/claw/search. */
export const memorySearch = controller(api.memory.search, async ({ body, user }) => {
  const checked = checkBody(memorySearchBodySchema, body);
  if (!user?.id) throw new ContractError(401, { success: false, error: 'Unauthorized' });
  try {
    return { success: true as const, data: await memoryController.searchFor(user.id, checked) };
  } catch (error) {
    throw failure(error, 'Error searching memory documents', 'Failed to search documents');
  }
});

/** POST /memory/index: a body that is not an object answers as one without a docId. */
export const memoryIndex = controller(
  api.memory.index,
  { invalidRequest: () => new ContractError(400, { success: false, error: 'docId is required' }) },
  async ({ body, user }) => {
    return answered(await memoryController.indexFor(body as unknown as VespaMemoryDocument, user?.id)) as {
      success: true;
      docId: unknown;
      message: string;
    };
  },
);

/**
 * POST /memory/replaceSession: replaces all SOPs and Facts of a session. Inherits repoUrl,
 * commitId and ticketId from one existing doc, deletes the current docs, then inserts the given ones.
 */
export const memoryReplaceSession = controller(api.memory.replaceSession, async ({ body, user }) => {
  const { sessionId, reviewStatus, docs } = checkBody(memoryReplaceSessionBodySchema, body);
  try {
    const userId = user?.id;
    if (!userId) throw new ContractError(401, { success: false, error: 'Unauthorized' });

    const prisma = DatabaseClient.getInstance();
    const owner = await prisma.user.findUnique({ where: { id: userId } });
    if (!owner) throw new ContractError(404, { success: false, error: 'User not found' });

    // Fetch one existing doc to inherit repoUrl/commitId/ticketId
    const existing = await searchMemory({ query: '', scope: 'all', limit: 1, offset: 0, sessionId }, userId);
    const contextDoc = existing.documents[0];

    // Verify this session's memory belongs to the caller before replacing it. replaceSession
    // deletes the existing docs for `sessionId`. The doc's `userId` field stores the owner's
    // email; contextDoc is the session's first existing doc.
    if (contextDoc && !contextDoc.userId) {
      logger.warn('replaceSession on a memory doc with no owner', { sessionId });
    }
    if (contextDoc?.userId && contextDoc.userId !== owner.email && contextDoc.userId !== userId) {
      logger.warn('Blocked cross-user replaceSession', { sessionId, owner: contextDoc.userId });
      throw new ContractError(403, { success: false, error: 'Forbidden' });
    }

    const repoUrl = contextDoc?.repoUrl ?? '';
    const commitId = contextDoc?.commitId ?? '';
    const ticketId = contextDoc?.ticketId ?? '';

    await vespaKnowledgeIngestionService.replaceSession(
      sessionId,
      owner.email,
      docs.map((d) => ({ ...d, repoUrl, commitId, ticketId, reviewStatus })),
    );

    return {
      success: true as const,
      sessionId,
      count: docs.length,
      message: `Replaced session memory with ${docs.length} document(s).`,
    };
  } catch (error) {
    throw failure(error, 'Error replacing session memory', 'Failed to replace session memory');
  }
});

/** GET /memory/sessionHistory?sessionId=: the normalized history of the caller's session recording. */
export const memorySessionHistory = controller(
  api.memory.sessionHistory,
  { invalidRequest: () => new ContractError(400, { success: false, error: 'sessionId is required' }) },
  async ({ query, user }) => {
    try {
      const userId = user?.id;
      if (!userId) throw new ContractError(401, { success: false, error: 'Unauthorized' });

      const { sessionId } = query;
      if (!sessionId) throw new ContractError(400, { success: false, error: 'sessionId is required' });

      const prisma = DatabaseClient.getInstance();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const record = await (prisma as any).sessionRecordingFile.findUnique({
        where: { sessionId },
        select: { url: true, userId: true },
      });

      // Require the session recording to belong to the caller; sessionRecordingFile is keyed by
      // a caller-supplied sessionId. Return 404 (not 403) so a foreign id is indistinguishable
      // from a missing one.
      if (!record?.url || record.userId !== userId) {
        throw new ContractError(404, { success: false, error: `No recording found for sessionId=${sessionId}` });
      }

      const history = await sessionHistoryService.extractSessionHistory(record.url);
      return { success: true as const, sessionId, data: history };
    } catch (error) {
      throw failure(error, 'Error fetching session history', 'Failed to fetch session history', false);
    }
  },
);

/** DELETE /memory/sessions: deletes every memory doc of the given sessions (MEMORY admin). 204. */
export const memoryDeleteSessions = controller(api.memory.deleteSessions, { checks: memoryAdmin }, async ({ body, user }, reply) => {
  const { sessionIds } = checkBody(memoryDeleteSessionsBodySchema, body);
  try {
    if (!user?.id) throw new ContractError(401, { success: false, error: 'Unauthorized' });

    logger.info(`[DocumentController] deleteBySessionIds count=${sessionIds.length}`);
    await Promise.all(sessionIds.map((sessionId) => vespaKnowledgeIngestionService.deleteSession(sessionId)));

    reply.status(204);
    return null;
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[DocumentController] deleteBySessionIds error:', error);
    throw new ContractError(500, { success: false, error: 'Internal server error' });
  }
});

/**
 * DELETE /memory/vespa-memory: deletes ALL docs of the Vespa memory schema (all users, all
 * sessions), page by page until none is left (MEMORY admin). 204. Irreversible.
 */
export const memoryCleanupAll = controller(api.memory.vespaMemory, { checks: memoryAdmin }, async ({ user }, reply) => {
  try {
    const userId = user?.id;
    if (!userId) throw new ContractError(401, { success: false, error: 'Unauthorized' });

    logger.warn(`[DocumentController] cleanupAllVespaMemory triggered by userId=${userId}`);

    let totalDeleted = 0;
    let hasMore = true;
    while (hasMore) {
      const result = await searchMemory({ query: '', scope: MemoryScope.ALL, limit: 400, offset: 0 }, '');
      const docs = result.documents;
      if (docs.length === 0) break;

      await Promise.all(docs.map((doc) => deleteMemory(doc.docId)));
      totalDeleted += docs.length;
      logger.info(`[DocumentController] cleanupAllVespaMemory deleted batch=${docs.length} total=${totalDeleted}`);

      // If fewer than 400 returned, we've reached the end
      if (docs.length < 400) hasMore = false;
    }

    logger.info(`[DocumentController] cleanupAllVespaMemory complete totalDeleted=${totalDeleted}`);
    reply.status(204);
    return null;
  } catch (error) {
    if (error instanceof ContractError) throw error;
    logger.error('[DocumentController] cleanupAllVespaMemory error:', error);
    throw new ContractError(500, { success: false, error: 'Internal server error' });
  }
});

/** PATCH /memory/:docId: the owner's partial update. */
export const memoryUpdate = controller(api.memory.update, async ({ params, body, user }) => {
  const fields = checkBody(memoryUpdateBodySchema, body);
  const { docId } = params;
  try {
    logger.info('Updating memory document', { docId });

    // Only the owner may modify a memory document. The doc's `userId` field stores the
    // owner's email (buildMemoryYql scope 'my'); accept the caller's email OR id to match
    // the stored convention.
    const existingDoc = await getMemoryById(docId);
    if (!existingDoc) throw new ContractError(404, { success: false, error: 'Memory document not found' });
    if (existingDoc.userId !== user?.email && existingDoc.userId !== user?.id) {
      logger.warn('Blocked cross-user memory update', { docId, owner: existingDoc.userId });
      throw new ContractError(403, { success: false, error: 'Forbidden' });
    }

    const updated = await updateMemory(docId, fields);
    if (!updated) throw new ContractError(404, { success: false, error: 'Memory document not found' });

    return { success: true as const, data: updated };
  } catch (error) {
    throw failure(error, 'Error updating memory document', 'Failed to update document');
  }
});

/** DELETE /memory/:docId: the owner deletes a doc. 204. */
export const memoryDelete = controller(api.memory.delete, async ({ params, user }, reply) => {
  const { docId } = params;
  try {
    logger.info('Deleting memory document', { docId });

    // Only the owner may delete a memory document (see memoryUpdate). The doc's `userId` holds
    // the owner's email.
    const docToDelete = await getMemoryById(docId);
    if (!docToDelete) throw new ContractError(404, { success: false, error: 'Memory document not found' });
    if (docToDelete.userId !== user?.email && docToDelete.userId !== user?.id) {
      logger.warn('Blocked cross-user memory delete', { docId, owner: docToDelete.userId });
      throw new ContractError(403, { success: false, error: 'Forbidden' });
    }

    await deleteMemory(docId);
    reply.status(204);
    return null;
  } catch (error) {
    throw failure(error, 'Error deleting memory document', 'Failed to delete document');
  }
});
