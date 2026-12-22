import { route } from '../../../core/api-route.js';
import { claw } from './claw/index.js';
import { unreadableString } from '../../../core/unreadable-string.js';
import { z } from 'zod';

// Desk metrics (dashboard login; desk owner, channel admin or the desk's metricsMinAccess tier;
// guests get trend-only reads). The agent-facing /desk-metrics/claw mount stays untyped.

/**
 * The metrics filters, as query strings. The list ones are JSON string arrays; an unreadable
 * value counts as empty, as before. Default range: the last 7 days (`startMs_endMs`, at most 90 days).
 */
export const deskMetricsQuery = z.object({
  timeRange: z.string().optional(),
  dateBasis: z.string().optional(),
  assigneeIds: z.string().optional(),
  /** Older clients: one assignee. */
  assigneeId: z.string().optional(),
  stageNames: z.string().optional(),
  priorities: z.string().optional(),
  userGroupIds: z.string().optional(),
  tagValues: z.string().optional(),
  aiCategories: z.string().optional(),
  customFieldKeys: z.string().optional(),
  customFieldPerKeyFilters: z.string().optional(),
});

const stageCount = z.object({ stageName: z.string(), count: z.number() });

/** One desk's (or the aggregated) metrics: shared/types/deskMetrics.ts DeskMetricsResponse. */
export const deskMetricsResponse = z.object({
  range: z.object({ from: z.string(), to: z.string() }),
  frt: z.object({ avgSeconds: z.number().nullable(), respondedTickets: z.number() }),
  rt: z.object({ avgSeconds: z.number().nullable(), resolvedTickets: z.number() }),
  csat: z.object({ avgScore: z.number().nullable(), scoredResponses: z.number(), good: z.number(), bad: z.number() }),
  counts: z.object({ openedInRange: z.number(), emailRepliesInRange: z.number(), stageCounts: z.array(stageCount) }),
  priority: z.array(z.object({ priority: z.string(), count: z.number() })),
  trend: z.array(z.object({ date: z.string(), opened: z.number(), closed: z.number() })),
  tagCategories: z.array(z.object({ tagCategory: z.string(), count: z.number() })),
  tagBreakdown: z.array(z.object({ tag: z.string(), tagCategory: z.string(), count: z.number() })),
  tickets: z.array(
    z.object({
      ticketId: z.string(),
      xyneId: z.string().nullable(),
      channelId: z.string(),
      /** Sealed (Ticket.title). */
      title: unreadableString().nullable(),
      createdAt: z.number(),
      priority: z.string(),
      stageName: z.string().nullable(),
      statusV2: z.string(),
      assigneeId: z.string().nullable(),
      assigneeName: z.string().nullable(),
      frtSeconds: z.number().nullable(),
      rtSeconds: z.number().nullable(),
      resolvedAt: z.number().nullable(),
      resolvedById: z.string().nullable(),
      resolvedByName: z.string().nullable(),
      stageMoves: z.array(z.object({ from: z.string(), to: z.string(), at: z.number(), seconds: z.number().nullable(), by: z.string().nullable() })).nullable(),
      csatScore: z.number().nullable(),
      csatRating: z.string().nullable(),
      customFields: z.record(z.string(), z.string()).nullable(),
      /** The ticket's text fields: their values are sealed, and a record can't carry sealed ones. */
      customFieldTexts: z.array(z.object({ field: z.string(), value: unreadableString() })).optional(),
      tags: z.array(z.object({ tagCategory: z.string(), tag: z.string() })).nullable(),
      hasMergedTickets: z.boolean(),
    }),
  ),
  agents: z.array(
    z.object({
      assigneeId: z.string().nullable(),
      assigneeName: z.string().nullable(),
      assigned: z.number(),
      stageCounts: z.array(stageCount),
      disposed: z.number(),
      responded: z.number(),
      resolved: z.number(),
      reopened: z.number(),
      avgFrtSeconds: z.number().nullable(),
      avgRtSeconds: z.number().nullable(),
      csatAvgScore: z.number().nullable(),
      csatScoredResponses: z.number(),
      csatGood: z.number(),
      csatBad: z.number(),
      emailReplies: z.number(),
    }),
  ),
  /** Set for guests: which widgets the desk shows them. */
  guestVisibility: z.record(z.string(), z.boolean()).optional(),
});

/** `/desk-metrics`: metrics across the caller's desks. Key order is the mount order. */
export const deskMetrics = route('/desk-metrics', {
  /** Claw's tools (`/claw/...`), before anything a `:param` path could capture. */
  claw,
  /** The caller's desks: owner, channel admin, or the desk's minimum SUPPORT access. */
  desks: {
    method: 'GET',
    path: '/desks',
    response: z.object({
      desks: z.array(
        z.object({
          channelId: z.string(),
          channelName: z.string().nullable(),
          deskType: z.string(),
          metricsEnabled: z.boolean(),
        }),
      ),
    }),
  },
  aggregate: {
    method: 'GET',
    path: '/aggregate',
    /** channelIds: comma-separated, at most DESK_METRICS_MAX_AGGREGATE_DESKS (checked by the controller). */
    query: deskMetricsQuery.extend({ channelIds: z.string().optional() }),
    response: deskMetricsResponse.extend({
      perDesk: z.array(
        z.object({
          channelId: z.string(),
          channelName: z.string().nullable(),
          avgFrtSeconds: z.number().nullable(),
          respondedTickets: z.number(),
          avgRtSeconds: z.number().nullable(),
          resolvedTickets: z.number(),
          csatAvgScore: z.number().nullable(),
          csatGood: z.number(),
          csatBad: z.number(),
          openedInRange: z.number(),
          emailRepliesInRange: z.number(),
        }),
      ),
      skipped: z.array(z.object({ channelId: z.string(), reason: z.enum(['not_found', 'forbidden', 'metrics_disabled', 'error']) })),
    }),
  },
});
