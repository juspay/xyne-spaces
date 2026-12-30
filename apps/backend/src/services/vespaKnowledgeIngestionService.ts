import { randomUUID } from 'crypto';
import removeMarkdown from 'remove-markdown';
import { logger } from '@/utils/logger';
import { searchMemory, insertMemory, deleteMemory } from './memoryService';
import { MemoryScope, VespaDocType, type VespaMemoryDocument } from '@/vespa/src/types';

/** Memory entries formerly extracted by the retired conversation-analysis pipeline. */
export interface ExtractedSOP {
  userQuery: string;
  content: string;
  tags: string[];
  filePointers: string[];
  repoUrl?: string;
  commitId?: string;
  ticketId?: string;
}

export type ExtractedFACT = ExtractedSOP;

const AGENT_NAME = 'conversation-analyst';
const MAX_CHUNK_SIZE = 5000; // Max characters per chatSummary chunk

/**
 * Chunk content into array for chatSummary field
 */
function chunkContent(content: string): string[] {
  if (content.length <= MAX_CHUNK_SIZE) {
    return [content];
  }

  const chunks: string[] = [];
  let start = 0;

  while (start < content.length) {
    let end = start + MAX_CHUNK_SIZE;
    
    // Try to break at a newline if possible
    if (end < content.length) {
      const lastNewline = content.lastIndexOf('\n', end);
      if (lastNewline > start) {
        end = lastNewline + 1;
      }
    }
    
    chunks.push(content.substring(start, end));
    start = end;
  }

  return chunks;
}

/**
 * Get a session's memory documents: the user's own (MY) or their whole workspace's (ALL).
 * Vespa tokenizes `sessionId`, so part of an id matches too: only exact matches are kept.
 */
async function getDocumentsForSession(sessionId: string, userId: string, scope: MemoryScope): Promise<VespaMemoryDocument[]> {
  const result = await searchMemory({ query: '', scope, limit: 400, offset: 0, sessionId }, userId);
  return result.documents.filter((doc) => doc.sessionId === sessionId);
}

/**
 * Delete a session's memory documents within `scope`
 */
async function deleteAllForSession(sessionId: string, user: { id: string; workspaceId: string }, scope: MemoryScope): Promise<void> {
  const existingDocs = await getDocumentsForSession(sessionId, user.id, scope);
  
  if (existingDocs.length === 0) {
    logger.info(`[VESPA-KNOWLEDGE] No existing documents to delete for session=${sessionId}`);
    return;
  }

  logger.info(`[VESPA-KNOWLEDGE] Deleting ${existingDocs.length} existing documents for session=${sessionId}`);
  
  for (const doc of existingDocs) {
    try {
      await deleteMemory(doc.docId, user.workspaceId);
    } catch (err) {
      logger.error(`[VESPA-KNOWLEDGE] Failed to delete doc ${doc.docId}:`, err);
    }
  }
  
  logger.info(`[VESPA-KNOWLEDGE] Deleted all existing documents for session=${sessionId}`);
}

export interface ReplaceSessionDoc {
  docType: 'fact' | 'sop';
  rawContent: string;
  userQuery?: string;
  tags: string[];
  filePointers: string[];
  repoUrl: string;
  commitId: string;
  ticketId: string;
  reviewStatus?: 'pending' | 'verified' | 'rejected';
}

export class VespaKnowledgeIngestionService {
  /**
   * Deletes a session's memory documents, of every owner in the user's workspace.
   */
  async deleteSession(sessionId: string, user: { id: string; workspaceId: string }): Promise<void> {
    await deleteAllForSession(sessionId, user, MemoryScope.ALL);
  }

  /** One of the user's own documents for a session, if any. */
  async getOwnSessionDoc(sessionId: string, userId: string): Promise<VespaMemoryDocument | undefined> {
    const [doc] = await getDocumentsForSession(sessionId, userId, MemoryScope.MY);
    return doc;
  }

  /**
   * Replace the owner's SOPs and Facts for a session.
   * Deletes the owner's existing docs for the session, then inserts the provided docs.
   * Other users' docs for the same session are left alone.
   * repoUrl/commitId/ticketId should be fetched by the caller from an existing doc.
   */
  async replaceSession(
    sessionId: string,
    owner: { id: string; email: string; workspaceId: string },
    docs: ReplaceSessionDoc[],
  ): Promise<void> {
    logger.info(`[VESPA-KNOWLEDGE] replaceSession start session=${sessionId} docs=${docs.length}`);

    await deleteAllForSession(sessionId, owner, MemoryScope.MY);

    const now = Date.now();
    for (const doc of docs) {
      const rawContent = doc.rawContent;
      const chatSummary = chunkContent(removeMarkdown(rawContent));
      const vespaDoc: VespaMemoryDocument = {
        docId:        randomUUID(),
        docType:      doc.docType === 'sop' ? VespaDocType.SOP : VespaDocType.FACT,
        userId:       owner.email,
        sessionId,
        repoUrl:      doc.repoUrl,
        commitId:     doc.commitId,
        ticketId:     doc.ticketId,
        userQuery:    doc.userQuery ?? '',
        tags:         doc.tags,
        filePointers: doc.filePointers,
        rawContent,
        chatSummary,
        createdAt:    now,
        updatedAt:    now,
        committedAt:  now,
        agentUsed:    AGENT_NAME,
        modelUsed:    [],
        parentRef:    '',
        reviewStatus: doc.reviewStatus ?? 'pending',
      };
      await insertMemory(vespaDoc);
      logger.info(`[VESPA-KNOWLEDGE] replaceSession inserted docId=${vespaDoc.docId} docType=${doc.docType}`);
    }

    logger.info(`[VESPA-KNOWLEDGE] replaceSession done session=${sessionId} inserted=${docs.length}`);
  }

    }

export const vespaKnowledgeIngestionService = new VespaKnowledgeIngestionService();
