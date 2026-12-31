import { route } from '../../../../core/api-route.js';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { z } from 'zod';

/**
 * The metrics filters, as query strings. The list ones are JSON string arrays; an unreadable
 * value counts as empty, as before. Default range: the last 7 days (`startMs_endMs`, at most 90 days).
 */
const deskMetricsQuery = z.object({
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
const deskMetricsResponse = z.object({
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

/** `/channels/:channelId/metrics`: one desk's metrics. */
export const metrics = route('/:channelId/metrics', {
  // One desk's metrics (dashboard login; channel member, and the desk owner, a channel admin or
// the metricsMinAccess tier; guests get trend-only). 403 when the desk has metrics turned off.
  get: {
    method: 'GET',
    path: '',
    params: z.object({ channelId: z.string().min(1) }),
    query: deskMetricsQuery,
    response: deskMetricsResponse,
  },
  // The desk's queue view: per group, the tickets waiting for an agent and each member's state,
  // open tickets, tickets received and time away. Same callers as `get`, guests excluded.
  assignment: {
    method: 'GET',
    path: '/assignment',
    params: z.object({ channelId: z.string().min(1) }),
    /** `startMs_endMs`, as on `get`. Default: the last 7 days. */
    query: z.object({ timeRange: z.string().optional() }),
    response: z.object({
      range: z.object({ from: z.string(), to: z.string() }),
      groups: z.array(
        z.object({
          userGroupId: z.string(),
          name: z.string(),
          maxWorkload: z.number().nullable(),
          overLimitPriority: z.string().nullable(),
          waiting: z.object({
            total: z.number(),
            oldestQueuedAt: z.number().nullable(),
            byPriority: z.array(z.object({ priority: z.string(), count: z.number() })),
            items: z.array(z.object({ ticketId: z.string(), priority: z.string(), queuedAt: z.number() })),
          }),
          agents: z.array(
            z.object({
              userId: z.string(),
              name: z.string().nullable(),
              state: z.enum(['ONLINE', 'BREAK', 'OFFLINE', 'INACTIVE']),
              breakUntil: z.number().nullable(),
              openOnDesk: z.number(),
              openInGroup: z.number(),
              assignedInRange: z.number(),
              breakSeconds: z.number(),
              offlineSeconds: z.number(),
              otherAwaySeconds: z.number(),
              awayPeriods: z.array(
                z.object({
                  kind: z.enum(['BREAK', 'OFFLINE', 'OTHER']),
                  from: z.number(),
                  to: z.number(),
                  startedBeforeRange: z.boolean(),
                  ongoing: z.boolean(),
                }),
              ),
            }),
          ),
        }),
      ),
    }),
  },
  // Tickets resolved or closed on one day, by agent and by hour. Same callers as `assignment`.
  agentHours: {
    method: 'GET',
    path: '/agent-hours',
    params: z.object({ channelId: z.string().min(1) }),
    /** dayStart: epoch ms of the day's first instant in the viewer's timezone. */
    query: z.object({ dayStart: z.coerce.number().int().positive() }),
    response: z.object({
      dayStartMs: z.number(),
      agents: z.array(
        z.object({
          userId: z.string().nullable(),
          name: z.string().nullable(),
          groupName: z.string().nullable(),
          hours: z.array(z.number()),
          total: z.number(),
          previousDayTotal: z.number(),
          previousWeekTotal: z.number(),
        }),
      ),
    }),
  },
});
