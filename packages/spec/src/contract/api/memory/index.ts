import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { claw, memoryIndexBodySchema, memorySearchBodySchema } from './claw/index.js';

// ─── Memory (/memory/...): dashboard login. ──────────────────────────────────────────────
// The Vespa memory schema (facts and SOPs an agent saved): search, index, update, delete,
// replace a session's docs, a session's history, and the admin cleanups. Memory lives only in
// Vespa; nothing here is encrypted. Claw's routes are `claw` (/memory/claw/...).
//
// The bodies below are the contracts' bodies; the controllers' `invalidRequest` keeps a bad
// body's old answer: 400 `{ success: false, error: 'Validation error: <path>: <message>, ...',
// timestamp }`, naming every issue.

const reviewStatus = z.enum(['pending', 'verified', 'rejected']);

/** POST /memory/search (and Claw's /memory/claw/search): one schema, defined with Claw's route. */
export { memorySearchBodySchema };

/**
 * PATCH /memory/:docId: a partial update; every update makes a new doc, except a change of
 * `reviewStatus` alone.
 */
export const memoryUpdateBodySchema = z
  .object({
    userQuery: z.string().optional(),
    chatSummary: z.array(z.string()).optional(),
    rawContent: z.string().optional(),
    tags: z.array(z.string()).optional(),
    filePointers: z.array(z.string()).optional(),
    commitId: z.string().optional(),
    reviewStatus: reviewStatus.optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided for update',
  });

/**
 * POST /memory/replaceSession: only the agent-editable fields. The backend derives docId, userId,
 * repoUrl, commitId, ticketId, chatSummary, timestamps, agentUsed, modelUsed and parentRef.
 */
export const memoryReplaceSessionBodySchema = z.object({
  sessionId: z.string().min(1),
  reviewStatus: reviewStatus.default('pending'),
  docs: z
    .array(
      z.object({
        docType: z.enum(['fact', 'sop']),
        rawContent: z.string(),
        userQuery: z.string().optional().default(''),
        tags: z.array(z.string()).default([]),
        filePointers: z.array(z.string()).default([]),
      }),
    )
    .min(1),
});

/** DELETE /memory/sessions. */
export const memoryDeleteSessionsBodySchema = z.object({
  sessionIds: z
    .array(z.string().uuid())
    .min(1, 'At least one sessionId is required')
    .max(100, 'Maximum 100 sessionIds per request'),
});

const docId = z.object({ docId: z.string() });

/**
 * `/memory`: the memory schema. Key order is the mount order: the literal DELETE addresses
 * (`/sessions`, `/vespa-memory`) come before `DELETE /:docId`, which would take them.
 */
export const memory = route('/memory', {
  /** Claw's tools (`/claw/...`), before anything a `:param` path could capture. */
  claw,
  /** `data` is the memory search result (documents and counts), as the service returns it. */
  search: {
    method: 'POST',
    path: '/search',
    body: memorySearchBodySchema,
    response: z.object({ success: z.literal(true), data: z.unknown() }),
  },
  /** Indexes a VespaMemoryDocument (memoryIndexBodySchema: the Vespa memory document's fields; the controller requires `docId`). */
  index: {
    method: 'POST',
    path: '/index',
    body: memoryIndexBodySchema,
    response: z.object({ success: z.literal(true), docId: z.unknown(), message: z.string() }),
  },
  replaceSession: {
    method: 'POST',
    path: '/replaceSession',
    body: memoryReplaceSessionBodySchema,
    response: z.object({ success: z.literal(true), sessionId: z.string(), count: z.number(), message: z.string() }),
  },
  /** A session recording's normalized history; 400 without a `sessionId`. */
  sessionHistory: {
    method: 'GET',
    path: '/sessionHistory',
    query: z.object({ sessionId: z.string().optional() }),
    response: z.object({ success: z.literal(true), sessionId: z.string(), data: z.unknown() }),
  },
  /** Deletes the workspace's memory docs of the given sessions (MEMORY admin): 204. */
  deleteSessions: {
    method: 'DELETE',
    path: '/sessions',
    body: memoryDeleteSessionsBodySchema,
    response: z.null(),
  },
  /** Deletes ALL memory docs of the admin's workspace (MEMORY admin): 204. Irreversible. */
  vespaMemory: {
    method: 'DELETE',
    path: '/vespa-memory',
    response: z.null(),
  },
  /** The owner's partial update; `data` is the updated doc. */
  update: {
    method: 'PATCH',
    path: '/:docId',
    params: docId,
    body: memoryUpdateBodySchema,
    response: z.object({ success: z.literal(true), data: z.unknown() }),
  },
  /** The owner deletes a doc: 204. */
  delete: {
    method: 'DELETE',
    path: '/:docId',
    params: docId,
    response: z.null(),
  },
});
