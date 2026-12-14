import { route } from '../../../../core/api-route.js';
import { z } from 'zod';

// ── Memory documents for Claw (/memory/claw) ──
// The documents live in Vespa only (not in an encrypted Postgres column), so the answer is not
// encrypted for the transit proxy.

/** POST /memory/search and POST /memory/claw/search: the search. */
export const memorySearchBodySchema = z.object({
  query: z.string().nullable().optional(),
  docId: z.string().optional(),
  scope: z.enum(['my', 'all']).default('all'),
  limit: z.number().int().min(1).max(100).default(20),
  offset: z.number().int().min(0).default(0),
  docType: z.enum(['fact', 'sop']).optional(),
  tags: z.array(z.string()).optional(),
  repoUrl: z.string().optional(),
  includeSummary: z.boolean().default(true),
  includeQuery: z.boolean().default(true),
  commitId: z.string().optional(),
  sessionId: z.string().optional(),
  filePointers: z.string().optional(),
  ticketId: z.string().optional(),
  parentRef: z.string().optional(),
  reviewStatus: z.enum(['pending', 'verified', 'rejected']).optional(),
});

/**
 * POST /memory/index and POST /memory/claw/index: a VespaMemoryDocument, stored as sent (the
 * backend sets `userId` to the caller's email and `workspaceId` to the owner's, and drops
 * `orgId`). The keys are the fields of the Vespa `memory` document (vespa-core memory.sd), the
 * only fields Vespa's feed accepts; values stay loose, as the backend never checked them.
 * `docId` is required by the backend, which answers its own 400 `docId is required`.
 */
export const memoryIndexBodySchema = z.object({
  docId: z.unknown().optional(),
  docType: z.unknown().optional(),
  orgId: z.unknown().optional(),
  workspaceId: z.unknown().optional(),
  userId: z.unknown().optional(),
  sessionId: z.unknown().optional(),
  repoUrl: z.unknown().optional(),
  commitId: z.unknown().optional(),
  ticketId: z.unknown().optional(),
  userQuery: z.unknown().optional(),
  tags: z.unknown().optional(),
  filePointers: z.unknown().optional(),
  chatSummary: z.unknown().optional(),
  rawContent: z.unknown().optional(),
  documentType: z.unknown().optional(),
  createdAt: z.unknown().optional(),
  updatedAt: z.unknown().optional(),
  committedAt: z.unknown().optional(),
  agentUsed: z.unknown().optional(),
  modelUsed: z.unknown().optional(),
  parentRef: z.unknown().optional(),
  reviewStatus: z.unknown().optional(),
  fileStoragePath: z.unknown().optional(),
});

const pullRequest = z.object({
  prId: z.number(),
  repoName: z.string(),
  sourceBranchName: z.string(),
  destinationBranchName: z.string(),
  prUrl: z.string(),
  status: z.string(),
});

/**
 * A memory document as Vespa returns it (transformMemoryHits). Vespa may leave out any field
 * the document was stored without, so all but `docId` are optional.
 */
const memoryDocument = z.object({
  docId: z.string(),
  docType: z.string().nullish(),
  userId: z.string().nullish(),
  sessionId: z.string().nullish(),
  repoUrl: z.string().nullish(),
  commitId: z.string().nullish(),
  ticketId: z.string().nullish(),
  userQuery: z.string().nullish(),
  tags: z.array(z.string()).nullish(),
  filePointers: z.array(z.string()).nullish(),
  chatSummary: z.array(z.string()).nullish(),
  rawContent: z.string().nullish(),
  createdAt: z.number().nullish(),
  updatedAt: z.number().nullish(),
  committedAt: z.number().nullish(),
  agentUsed: z.union([z.string(), z.array(z.string())]).nullish(),
  modelUsed: z.union([z.string(), z.array(z.string())]).nullish(),
  parentRef: z.string().nullish(),
  reviewStatus: z.string().nullish(),
  relevanceScore: z.number().nullish(),
  pullRequests: z.array(pullRequest).optional(),
});

/** `/memory/claw`. Key order is the mount order. */
export const claw = route('/claw', {
  search: {
    method: 'POST',
    path: '/search',
    body: memorySearchBodySchema,
    response: z.object({
      success: z.literal(true),
      data: z.object({ documents: z.array(memoryDocument), totalCount: z.number(), hasMore: z.boolean() }),
    }),
  },
  /**
   * POST /memory/index and POST /memory/claw/index: indexes a document (VespaMemoryDocument) as
   * the caller's, stored as sent but for its owner. `docId` is required by the backend, which
   * answers its own 400; it is echoed back as sent.
   */
  index: {
    method: 'POST',
    path: '/index',
    body: memoryIndexBodySchema,
    response: z.object({ success: z.literal(true), docId: z.unknown(), message: z.string() }),
  },
});
