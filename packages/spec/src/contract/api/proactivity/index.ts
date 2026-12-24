import { route } from '../../../core/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../../core/unreadable-string.js';

const dateish = z.union([z.date(), z.string()]);

// `/proactivity` (proactivityRouter), moved out of workspace-tools/: its contracts and its own copies of the schemas.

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
  conversationId: z.string().nullable(),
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

/**
 * An XOR request tried again: the state XOR reads and its yes/no questions keyed by question id
 * (each `{ type: 'noul', instructions, criteria? }`, checked by the handler: 1 to 100 of them).
 */
const xorTryBody = z.object({ state: z.string(), questions: z.record(z.string(), z.unknown()) });

// ─── Channels desks (`/channels-desks`): a desk fed by an app's channels ───────

const deskId = z.object({ channelId: z.string() });
// ─── Proactivity (`/proactivity`) ──────────────────────────────────────────────

// ─── Knowledge documents (`/knowledge`) ────────────────────────────────────────

// ─── Commit analysis (`/commits/analyze`) ──────────────────────────────────────

// ─── The caller's custom AI instruction (`/custom-instruction`) ────────────────

// ─── The analytics query language (`/analytics-query`) ─────────────────────────
// The query itself is checked by the query service's parser, with its own answers.

/** `/proactivity`: why the assistant spoke up, and the workspace's decisions. */
export const proactivity = route('/proactivity', {
  /** Why the assistant spoke up on a message. */
  why: { method: 'GET', path: '/why/:messageId', params: z.object({ messageId: z.string() }), response: z.object({ success: z.boolean(), decisions: z.array(decision) }) },
  decisionDrafts: { method: 'GET', path: '/decisions/:id/drafts', params: z.object({ id: z.string() }), response: z.object({ success: z.boolean(), drafts: z.array(agentRun) }) },
  /** The workspace's recent decisions (workspace admin). */
  workspaceDecisions: {
    method: 'GET',
    path: '/workspace/decisions',
    query: z.object({ before: z.string().optional(), channelId: z.string().optional(), limit: z.string().optional(), outcome: z.string().optional() }),
    response: z.object({
      success: z.boolean(),
      // question / text: the message's sealed content, as stored.
      decisions: z.array(decision.extend({ channelName: z.string().nullable(), question: unreadableString().nullable() })),
      channels: z.array(z.object({ id: z.string(), name: z.string(), agentProactivityMode: z.string() })),
      nextBefore: dateish.nullable(),
    }),
  },
  /** A message's full decision trace (workspace admin). */
  trace: { method: 'GET', path: '/trace/:messageId', params: z.object({ messageId: z.string() }), response: z.object({
      success: z.boolean(),
      message: z
        .object({ messageId: z.string(), text: unreadableString(), senderName: z.string().nullable(), channelId: z.string(), channelName: z.string(), createdAt: dateish })
        .nullable(),
      decisions: z.array(
        decision.extend({
          workspaceId: z.string(),
          senderId: z.string(),
          parentEpisodeId: z.string().nullable(),
          runs: z.array(agentRun),
          messages: z.array(z.object({ messageId: z.string(), text: unreadableString(), createdAt: dateish })),
          xorCalls: z.array(
            z.object({
              id: z.string(),
              workspaceId: z.string(),
              channelId: z.string(),
              agentSlug: z.string().nullable(),
              createdAt: dateish,
              decisionId: z.string(),
              step: z.string(),
              durationMs: z.number(),
              failed: z.boolean(),
              input: z.string(),
              questions: z.array(
                z.object({
                  key: z.string(),
                  id: z.string(),
                  workspaceId: z.string(),
                  channelId: z.string(),
                  callId: z.string(),
                  instructions: z.string(),
                  criteriaTrue: z.string().nullable(),
                  criteriaFalse: z.string().nullable(),
                  probability: z.number().nullable(),
                }),
              ),
            }),
          ),
        }),
      ),
      xorModel: z.string(),
      /** The decision thresholds in force (null when the configuration has none). */
      thresholds: z
        .object({
          gate: z.record(z.string(), z.number()),
          route: z.record(z.string(), z.number()),
          beforePosting: z.record(z.string(), z.number()),
          followUp: z.record(z.string(), z.number()),
        })
        .nullable(),
    }) },
  /** Tries the decision engine on a hand-written state and questions (workspace admin). */
  xorTry: { method: 'POST', path: '/xor/try', body: xorTryBody, response: z.object({ success: z.boolean(), probabilities: z.record(z.string(), z.number().nullable()) }) },
});
