import { route } from '../../enc-contracts/api-route.js';
import { z } from 'zod';

const dateish = z.union([z.date(), z.string()]);

// `/channels-desks` (channelsDesksRouter), moved out of workspace-tools/: its contracts and its own copies of the schemas.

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

const anyBody = z.record(z.string(), z.unknown());

// ─── Channels desks (`/channels-desks`): a desk fed by an app's channels ───────

const deskId = z.object({ channelId: z.string() });

// ─── Proactivity (`/proactivity`) ──────────────────────────────────────────────

// ─── Knowledge documents (`/knowledge`) ────────────────────────────────────────

// ─── Commit analysis (`/commits/analyze`) ──────────────────────────────────────

// ─── The caller's custom AI instruction (`/custom-instruction`) ────────────────

// ─── The analytics query language (`/analytics-query`) ─────────────────────────
// The query itself is checked by the query service's parser, with its own answers.

/** `/channels-desks`: a desk fed by an app's channels. */
export const channelsDesks = route('/channels-desks', {
  /** The app feeding a Channels desk (desk owner or a channel admin). */
  get: { method: 'GET', path: '/:channelId', params: deskId, response: z.object({ app: namedChannel.nullable() }) },
  /** The app's channels on the desk, and the ones that can be added. */
  channels: { method: 'GET', path: '/:channelId/channels', params: deskId, response: z.object({ added: z.array(namedChannel), available: z.array(namedChannel) }) },
  addChannel: {
    method: 'POST',
    path: '/:channelId/channels',
    params: deskId,
    body: z.object({ channelId: z.string().optional() }),
    response: successAnswer,
  },
  removeChannel: {
    method: 'DELETE',
    path: '/:channelId/channels/:sourceChannelId',
    params: z.object({ channelId: z.string(), sourceChannelId: z.string() }),
    response: successAnswer,
  },
});
