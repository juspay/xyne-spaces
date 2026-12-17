import { route } from '../../../core/api-route.js';
import { unreadableString } from '../../../core/unreadable-string.js';
import { z } from 'zod';

const dateish = z.union([z.date(), z.string()]);

// `/analytics-query` (analyticsQueryRouter), moved out of workspace-tools/: its contracts and its own copies of the schemas.

// Channels desks, proactivity, knowledge documents, commit analysis, the caller's custom AI
// instruction and the analytics query language. All need a login; the admin-only routes say so.

const successAnswer = z.object({ success: z.boolean() });
/** A proactivity decision on a message. */
const decision = z.object({
  id: z.string(),
  channelId: z.string(),
  kind: z.string(),
  mode: z.string(),
  messageIds: z.array(z.string()),
  conversationId: z.string().nullable(),
  gate: z.string(),
  agentSlug: z.string().nullable(),
  outcome: z.string().nullable(),
  reason: z.string().nullable(),
  score: z.number().nullable(),
  createdAt: dateish,
});
/** An agent run a decision started. */
const agentRun = z.object({
  agentSlug: z.string(),
  status: z.string(),
  task: z.string(),
  result: z.string().nullable(),
  error: z.string().nullable(),
  model: z.string().nullable(),
  totalMs: z.number().nullable(),
  toolCalls: z.array(
    z.object({ toolName: z.string(), args: z.string(), result: z.string(), isError: z.boolean(), durationMs: z.number().nullable() }),
  ),
  startedAt: z.string(),
  completedAt: z.string().nullable(),
});
const knowledgeDocumentRow = z.object({
  workspaceId: z.string(),
  id: z.string(),
  projectId: z.string(),
  repositoryUrl: z.string().nullable(),
  title: z.string(),
  content: z.string(),
  sourceKnowledgeId: z.string().nullable(),
  workflowExecutionId: z.string().nullable(),
  conversationId: z.string().nullable(),
  approvedBy: z.string(),
  approvedAt: dateish,
  createdAt: dateish,
  updatedAt: dateish,
  metadata: z.unknown(),
});
const namedChannel = z.object({ id: z.string(), name: z.string() });
/** The query service's answer: rows and timing, or (with `success: false`, answered as a 400) its error. */
const queryResult = z.object({
  success: z.boolean(),
  data: z.array(z.record(z.string(), z.unknown())).optional(),
  /** The rows' sealed values, by row and column: null in `data`. */
  texts: z.array(z.object({ row: z.number(), field: z.string(), value: unreadableString() })).optional(),
  error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }).optional(),
  metadata: z.object({ count: z.number(), executionTimeMs: z.number() }).optional(),
});
const fieldInfo = z.object({
  name: z.string(),
  type: z.string(),
  sortable: z.boolean(),
  filterable: z.boolean(),
  aggregatable: z.boolean(),
  description: z.string().optional(),
  enumType: z.string().optional(),
  enumValues: z.array(z.string()).optional(),
  fieldId: z.string().optional(),
});

/**
 * An analytics query. The query service's parser checks it again (its own 400 `PARSE_ERROR`: the
 * operators, the aggregation functions, positive limits), so the nested parts stay loose here.
 * `visualizationType` is not read: the dashboard stores it with the saved query and sends the
 * stored query back as is.
 */
const analyticsQueryBody = z.object({
  entityType: z.string(),
  projectId: z.string().optional(),
  select: z.array(z.string()).optional(),
  filters: z.unknown().optional(),
  aggregations: z.array(z.unknown()).optional(),
  groupBy: z.array(z.string()).optional(),
  orderBy: z.array(z.unknown()).optional(),
  limit: z.number().optional(),
  offset: z.number().optional(),
  dateGranularity: z.string().optional(),
  visualizationType: z.unknown().optional(),
});

// ─── Channels desks (`/channels-desks`): a desk fed by an app's channels ───────

const deskId = z.object({ channelId: z.string() });
// ─── Proactivity (`/proactivity`) ──────────────────────────────────────────────

// ─── Knowledge documents (`/knowledge`) ────────────────────────────────────────

// ─── Commit analysis (`/commits/analyze`) ──────────────────────────────────────

// ─── The caller's custom AI instruction (`/custom-instruction`) ────────────────

// ─── The analytics query language (`/analytics-query`) ─────────────────────────
// The query itself is checked by the query service's parser, with its own answers.

/** `/analytics-query`: the analytics query language. Key order is the mount order. */
export const analyticsQuery = route('/analytics-query', {
  fields: { method: 'GET', path: '/fields', query: z.object({ entityType: z.string().optional() }), response: z.object({ success: z.boolean(), data: z.object({ system: z.array(fieldInfo), custom: z.array(fieldInfo) }) }) },
  validate: { method: 'POST', path: '/validate', body: analyticsQueryBody, response: z.object({ success: z.boolean(), valid: z.boolean() }) },
  execute: { method: 'POST', path: '', body: analyticsQueryBody, response: queryResult },
});
