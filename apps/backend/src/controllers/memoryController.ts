import { Request, Response } from 'express';
import { logger } from '@/utils/logger';
import { searchMemory, getMemoryById, insertMemory } from '@/services/memoryService';
import { VespaDocType, VespaMemoryDocument } from '@/vespa/src/types';
import { DatabaseClient } from '@/database/client';
import { redisService } from '@/services/redisService';
import { buildSessionRecordingKey, SESSION_RECORDING_KEYS_SET } from '@/utils/sessionRecordingKeys';

export interface SessionTurnPayload {
  sessionId: string;
  repoUrl: string;
  ticketId?: string;
  commitId?: string;
  agentUsed: string[];
  modelUsed: string[];
  messages: any[];
  startTime?: string;
}

/** A memory route's answer: its status and JSON body (the Express handlers send it; typed controllers return it). */
export type MemoryAnswer = { status: number; body: { success: boolean; error?: string } & Record<string, unknown> };


/**
 * Controller for memory/knowledge base operations
 * Used by external services (e.g., Electron) to interact with Vespa memory schema
 */
export class MemoryController {
  /**
   * POST /api/memory/index (and Claw's /api/memory/claw/index)
   * Index a new document in the memory schema
   */
  indexMemoryDocument = async (req: Request, res: Response): Promise<void> => {
    const { status, body } = await this.indexFor(req.body, req.user?.id);
    res.status(status).json(body);
  };

  /** The index behind indexMemoryDocument (and the typed POST /memory/index): its status and body. */
  indexFor = async (document: VespaMemoryDocument, userId: string | undefined): Promise<MemoryAnswer> => {
    try {
      if (!userId) {
        return { status: 401, body: { success: false, error: 'Unauthorized' } };
      }

      // Validate required fields
      if (!document.docId) {
        return {
          status: 400,
          body: {
            success: false,
            error: 'docId is required',
          },
        };
      }

      // Get user from database to get email
      const prisma = DatabaseClient.getInstance();
      const user = await prisma.user.findUnique({
        where: { id: userId },
      });

      if (!user) {
        return {
          status: 404,
          body: {
            success: false,
            error: 'User not found',
          },
        };
      }

      // Replace document userId with user's email
      document.userId = user.email;

      // The underlying insert is an upsert keyed on the caller-supplied docId, so reject when
      // the docId already belongs to another user. The owner is stored as either email or id.
      const existingDoc = await getMemoryById(document.docId);
      if (
        existingDoc &&
        existingDoc.userId !== user.email &&
        existingDoc.userId !== userId
      ) {
        logger.warn('Blocked cross-user memory overwrite', {
          docId: document.docId,
          owner: existingDoc.userId,
        });
        return { status: 403, body: { success: false, error: 'Forbidden' } };
      }

      logger.info('Indexing memory document', {
        docId: document.docId,
        userId: document.userId,
        docType: document.docType,
        sessionId: document.sessionId,
      });

      await insertMemory(document);

      logger.info('Memory document indexed successfully', {
        docId: document.docId,
      });

      return {
        status: 200,
        body: {
          success: true,
          docId: document.docId,
          message: 'Document indexed successfully',
        },
      };
    } catch (error) {
      logger.error('Error indexing memory document', {
        error: error instanceof Error ? error.message : 'Unknown error',
        stack: error instanceof Error ? error.stack : undefined,
      });

      return {
        status: 500,
        body: {
          success: false,
          error: 'Failed to index document',
          message: error instanceof Error ? error.message : 'Unknown error',
        },
      };
    }
  };

  /**
   * The memory search, from the checked body (the typed POST /memory/search and POST
   * /memory/claw/search).
   */
  searchFor = async (userId: string, body: Record<string, any>) => {
    const { query, scope, limit, offset, docType, tags, repoUrl, commitId, sessionId, filePointers, ticketId, parentRef, reviewStatus, includeQuery, includeSummary, docId } = body;

    logger.info('Searching memory documents', {
      query: query?.substring(0, 100),
      scope,
      limit,
      offset,
    });

    return searchMemory(
      { query, scope, limit, offset, docType, tags, repoUrl, commitId, sessionId, filePointers, ticketId, parentRef, reviewStatus, includeQuery, includeSummary , docId },
      userId,
    );
  };

  /**
   * GET /api/memory/:docId
   * Get a single document by docId
   */
  getMemoryDocument = async (req: Request, res: Response): Promise<void> => {
    try {
      const { docId } = req.params;

      if (!docId) {
        res.status(400).json({
          success: false,
          error: 'docId is required'
        });
        return;
      }

      logger.info('Getting memory document', { docId });

      const document = await getMemoryById(docId);

      if (!document) {
        res.status(404).json({
          success: false,
          error: 'Document not found',
          message: `No document found with docId: ${docId}`,
        });
        return;
      }

      logger.info('Memory document retrieved successfully', { docId });

      res.status(200).json({
        success: true,
        docId,
        data: document,
      });
    } catch (error) {
      logger.error('Error getting memory document', {
        error: error instanceof Error ? error.message : 'Unknown error',
        stack: error instanceof Error ? error.stack : undefined,
      });

      res.status(500).json({
        success: false,
        error: 'Failed to get document',
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  };

  /**
   * GET /api/memory/session/:sessionId
   * Get all documents by sessionId and optionally filter by docType
   */
  getMemoryDocumentsBySession = async (req: Request, res: Response): Promise<void> => {
    try {
      const { sessionId } = req.params;
      const { docType } = req.query;
      const userId = req.user?.id;

      if (!userId) {
        res.status(401).json({ success: false, error: 'Unauthorized' });
        return;
      }

      if (!sessionId) {
        res.status(400).json({
          success: false,
          error: 'sessionId is required'
        });
        return;
      }

      logger.info('Getting memory documents by session', { sessionId, docType });

      const result = await searchMemory(
        {
          query: '',
          scope: 'all',
          limit: 50,
          offset: 0,
          sessionId,
          docType: docType as VespaDocType,
        },
        userId,
      );

      res.status(200).json({
        success: true,
        sessionId,
        docType: docType || null,
        count: result.documents.length,
        data: result,
      });
    } catch (error) {
      logger.error('Error getting memory documents by session', {
        error: error instanceof Error ? error.message : 'Unknown error',
        stack: error instanceof Error ? error.stack : undefined,
      });

      res.status(500).json({
        success: false,
        error: 'Failed to get documents by session',
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  };

  /**
   * POST /api/memory/turn
   * Buffer session recording data in Redis.
   * Called by external services (e.g., CLI) to append messages to a session.
   */
  bufferSessionTurn = async (req: Request, res: Response): Promise<void> => {
    try {
      const payload: SessionTurnPayload = req.body;

      // get userId since we have authenticated the user
      const userId = req.user?.id;

      if (!userId) {
        res.status(401).json({ success: false, error: 'Unauthorized' });
        return;
      }

      if (!payload.sessionId) {
        res.status(400).json({ success: false, error: 'sessionId is required' });
        return;
      }

      if (!payload.messages || !Array.isArray(payload.messages)) {
        res.status(400).json({ success: false, error: 'messages array is required' });
        return;
      }

      const { sessionId } = payload;

      // Build Redis key
      const redisKey = buildSessionRecordingKey(userId, sessionId);

      // Store batch with all session info needed for GCS reconstruction
      const batchData: Record<string, any> = {
        sessionId,
        userId,
        repoUrl: payload.repoUrl,
        agentUsed: payload.agentUsed,
        modelUsed: payload.modelUsed,
        timestamp: new Date().toISOString(),
        messages: payload.messages,
      };

      if (payload.ticketId) {
        batchData.ticketId = payload.ticketId;
      }
      if (payload.commitId) {
        batchData.commitId = payload.commitId;
      }

      // Push to Redis list, add to tracking set, and set TTL
      await redisService.rpush(redisKey, JSON.stringify(batchData));
      await redisService.sadd(SESSION_RECORDING_KEYS_SET, redisKey);
      await redisService.expire(redisKey, 86400); // 24h TTL

      logger.info('Session messages buffered in Redis', {
        sessionId,
        messageCount: payload.messages.length,
        redisKey,
      });

      res.status(200).json({
        success: true,
        sessionId,
        messageCount: payload.messages.length,
        message: 'Messages buffered in Redis.',
      });
    } catch (error) {
      logger.error('Error buffering session messages', {
        error: error instanceof Error ? error.message : 'Unknown error',
        stack: error instanceof Error ? error.stack : undefined,
      });

      res.status(500).json({
        success: false,
        error: 'Failed to buffer messages',
        message: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  };
}

// Export singleton instance
export const memoryController = new MemoryController();