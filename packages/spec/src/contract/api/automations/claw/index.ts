import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { clawPage, commaList, queryFlag } from '../../claw-query.js';

// ── Workflows for Claw (/automations/claw), app login ──
// Reads of the Workflow and WorkflowExecution rows (automations are workflows of type
// `Automations`), with the caller's ACL and workspace. No sealed column.

const id = z.string().min(1).max(64);
const text = z.string().min(1).max(200);

/** A workflow; `trigger`, `stepCount`, `authorId` and `description` are read from an automation's config and metadata. */
const workflow = z.object({
  id: z.string(),
  workflowName: z.string().nullable(),
  status: z.string(),
  /** The trigger's event; `NO_OP` on a workflow that is not an automation. */
  eventType: z.string(),
  /** The trigger's type and the channels it is scoped to; null when the config has no trigger. */
  trigger: z.object({ type: z.string(), channelIds: z.array(z.string()) }).nullable(),
  stepCount: z.number(),
  /** Who wrote this version (editing an approved automation makes a new version, stamped with the editor). */
  authorId: z.string().nullable(),
  description: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

/** `/automations/claw`. */
export const claw = route('/claw', {
  /** The workspace's workflows that match, last updated first. */
  workflows: {
    method: 'GET',
    path: '/workflows',
    query: z.object({
      /** The name, ignoring case. */
      name: text.optional(),
      /** Part of the name, ignoring case. */
      nameContains: text.optional(),
      /** Only workflows with a name. */
      named: queryFlag.optional(),
      workflowType: id.optional(),
      /** Any of these statuses, comma-separated. */
      statuses: commaList(20).optional(),
      /** Any of these trigger events, comma-separated. */
      eventTypes: commaList(50).optional(),
      /** Workflows whose config mentions this id anywhere (a text match). */
      referencesId: id.optional(),
      /** Which timestamp `from` and `to` apply to. */
      dateField: z.enum(['createdAt', 'updatedAt']).default('createdAt'),
      from: z.coerce.date().optional(),
      to: z.coerce.date().optional(),
      ...clawPage(500, 50, 10_000),
    }),
    response: z.object({ workflows: z.array(workflow) }),
  },
  /**
   * The runs since `since` of the workflows in `workflowIds` or of type `workflowType` (one of
   * them is required): how many, per status, the ten users who started the most, the first and
   * the last. Top-level runs only, unless `includeChildren=true`.
   */
  workflowStats: {
    method: 'GET',
    path: '/workflow-stats',
    query: z.object({
      workflowIds: commaList(50).optional(),
      workflowType: id.optional(),
      since: z.coerce.date(),
      includeChildren: queryFlag.optional(),
    }),
    response: z.object({
      totalRuns: z.number(),
      byStatus: z.array(z.object({ status: z.string(), count: z.number() })),
      topUsers: z.array(z.object({ userId: z.string(), count: z.number() })),
      firstRunAt: z.string().nullable(),
      lastRunAt: z.string().nullable(),
    }),
  },
});
