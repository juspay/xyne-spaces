import { route } from '../../../../core/api-route.js';
import { z } from 'zod';
import { unreadableString } from '../../../../core/unreadable-string.js';
import { TicketPriority } from '../../../enums.js';
import { DESK_METRIC_KEYS, DESK_METRICS_MAX_AGGREGATE_DESKS } from '../../../types.js';

// ── Agent-facing desk metrics (/desk-metrics/claw), behind the spaces-desk-metrics MCP tool ──

/** Same as the backend's MAX_CUSTOM_RANGE_DAYS (deskMetricsController). */
const MAX_LAST_DAYS = 90;
/** Cap on cohort rows the agent surface will return in one call. */
const MAX_TICKET_ROWS = 50;
/** Each requested field is a GROUP BY over the cohort's form values. */
const MAX_BREAKDOWN_FIELDS = 5;

const queryBody = z
  .object({
    channelIds: z.array(z.string().min(1)).min(1).max(DESK_METRICS_MAX_AGGREGATE_DESKS),
    timeRange: z.string().min(1).optional(),
    lastDays: z.number().int().positive().max(MAX_LAST_DAYS).optional(),
    metrics: z.array(z.enum(DESK_METRIC_KEYS)).min(1).optional(),
    includeTickets: z.number().int().nonnegative().max(MAX_TICKET_ROWS).optional(),
    customFieldBreakdown: z.array(z.string().min(1)).max(MAX_BREAKDOWN_FIELDS).optional(),
    assigneeIds: z.array(z.string().min(1)).optional(),
    stageNames: z.array(z.string().min(1)).optional(),
    priorities: z.array(z.nativeEnum(TicketPriority)).optional(),
    userGroupIds: z.array(z.string().min(1)).optional(),
    tagValues: z.array(z.string().min(1)).optional(),
    aiCategories: z.array(z.string().min(1)).optional(),
    aiSubCategories: z.array(z.string().min(1)).optional(),
    customFieldFilter: z
      .object({
        keys: z.array(z.string().min(1)).min(1),
        perKeyFilters: z
          .record(
            z.string(),
            z.object({
              values: z.array(z.string()).optional(),
              textTerms: z.array(z.string().min(1)).optional(),
            }),
          )
          .optional(),
      })
      .optional(),
  })
  .strict();

const deskSummary = z.object({
  channelId: z.string(),
  channelName: z.string().nullable(),
  deskType: z.string(),
  metricsEnabled: z.boolean(),
});

const stageCount = z.object({ stageName: z.string(), count: z.number() });

const ticketRow = z.object({
  ticketId: z.string(),
  xyneId: z.string().nullable(),
  channelId: z.string(),
  title: z.string().nullable(),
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
  /** STRING fields' texts (encrypted), by field name; customFields holds the other fields. */
  customFieldTexts: z.array(z.object({ field: z.string(), text: unreadableString() })).nullable().optional(),
  tags: z.array(z.object({ tagCategory: z.string(), tag: z.string() })).nullable(),
  hasMergedTickets: z.boolean(),
});

const agentRow = z.object({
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
});

const perDeskRow = z.object({
  channelId: z.string(),
  channelName: z.string().nullable(),
  avgFrtSeconds: z.number().nullable().optional(),
  respondedTickets: z.number().optional(),
  avgRtSeconds: z.number().nullable().optional(),
  resolvedTickets: z.number().optional(),
  csatAvgScore: z.number().nullable().optional(),
  csatGood: z.number().optional(),
  csatBad: z.number().optional(),
  openedInRange: z.number().optional(),
  emailRepliesInRange: z.number().optional(),
});

/** DeskMetricsQueryResponse: the requested slices only, the desks read and skipped, and notes. */
const queryAnswer = z.object({
  range: z.object({ from: z.string(), to: z.string() }),
  frt: z.object({ avgSeconds: z.number().nullable(), respondedTickets: z.number() }).optional(),
  rt: z.object({ avgSeconds: z.number().nullable(), resolvedTickets: z.number() }).optional(),
  csat: z.object({ avgScore: z.number().nullable(), scoredResponses: z.number(), good: z.number(), bad: z.number() }).optional(),
  counts: z.object({ openedInRange: z.number(), emailRepliesInRange: z.number(), stageCounts: z.array(stageCount) }).optional(),
  priority: z.array(z.object({ priority: z.string(), count: z.number() })).optional(),
  trend: z.array(z.object({ date: z.string(), opened: z.number(), closed: z.number() })).optional(),
  agents: z.array(agentRow).optional(),
  tagCategories: z.array(z.object({ tagCategory: z.string(), count: z.number() })).optional(),
  tagBreakdown: z.array(z.object({ tag: z.string(), tagCategory: z.string(), count: z.number() })).optional(),
  customFields: z
    .array(z.object({ field: z.string(), multiValue: z.boolean(), ticketsWithValue: z.number(), distinctValues: z.number() }))
    .optional(),
  customFieldBreakdown: z
    .array(
      z.object({
        field: z.string(),
        multiValue: z.boolean(),
        /** `value`, or `text` for a STRING field's text (encrypted). */
        values: z.array(z.object({ value: z.string().optional(), text: unreadableString().optional(), tickets: z.number() })),
        truncated: z.boolean().optional(),
      }),
    )
    .optional(),
  aiCategoryCounts: z.array(z.object({ aiCategory: z.string(), count: z.number() })).optional(),
  aiSubCategoryCounts: z.array(z.object({ aiCategory: z.string(), aiSubCategory: z.string(), count: z.number() })).optional(),
  tickets: z.array(ticketRow).optional(),
  ticketsTruncated: z.boolean().optional(),
  desks: z.array(deskSummary),
  skipped: z.array(z.object({ channelId: z.string(), reason: z.enum(['not_found', 'forbidden', 'metrics_disabled', 'error']) })),
  perDesk: z.array(perDeskRow).optional(),
  notes: z.array(z.string()),
});

/** `/desk-metrics/claw`. Key order is the mount order. */
export const claw = route('/claw', {
  desks: {
    method: 'GET',
    path: '/desks',
    response: z.object({ desks: z.array(deskSummary) }),
  },
  query: {
    method: 'POST',
    path: '/query',
    body: queryBody,
    response: queryAnswer,
  },
});
