// Contract parts: @xyne/spec (contract/types). Re-exported here so existing imports keep working; the rest is client code.
export * from '@xyne/spec/contract/types';
import { DESK_METRIC_KEYS } from '@xyne/spec/contract/types';

export const parseDeskMetricsGuestVisibility = (raw?: string | null): Record<string, boolean> => {
  try {
    return (JSON.parse(raw || '{}') as Record<string, boolean> | null) ?? {};
  } catch {
    return {};
  }
};

const ACCESS_RANK: Record<string, number> = { READ: 1, WRITE: 2, ADMIN: 3 };

/** Any SUPPORT access type at or above the desk's metricsMinAccess (null = WRITE). */
export const meetsDeskInsightsAccess = (
  supportAccessTypes: readonly string[],
  metricsMinAccess?: string | null,
): boolean =>
  supportAccessTypes.some(type => ACCESS_RANK[type] >= ACCESS_RANK[metricsMinAccess ?? 'WRITE']);

/**
 * Desk metrics dashboard payload — GET /api/channels/:channelId/metrics.
 *
 * All metrics are computed from the ticket_activities table (single query
 * source, scoped by the denormalized channelId), so they are forward-only:
 * they cover activity recorded since the desk-metrics feature was deployed.
 */

/** Which tickets the range picks: created in it (default), or also older ones active in it. */
export type DeskMetricsDateBasis = 'created' | 'active';

/** One stage change on a ticket. `seconds` is the time spent in `from` before it. */
export interface DeskMetricsStageMove {
  from: string;
  to: string;
  at: number; // epoch ms
  seconds: number | null;
  by: string | null; // who made the change; 'Automation' when an automation did
}

/**
 * Per-ticket drill-down row (newest cohort tickets). `Text` is what a text field's value is held
 * as: the text in a client, an UnreadableString in the backend.
 */
export interface DeskMetricsTicketRow<Text = string> {
  ticketId: string;
  xyneId: string | null;
  channelId: string;
  title: Text | null;
  createdAt: number; // epoch ms
  priority: string;
  stageName: string | null;
  statusV2: string;
  assigneeId: string | null;
  assigneeName: string | null;
  frtSeconds: number | null;
  rtSeconds: number | null;
  resolvedAt: number | null; // epoch ms; latest resolution, where rtSeconds ends
  resolvedById: string | null; // who made the change resolvedAt marks; null for an automation
  resolvedByName: string | null; // 'Automation' when an automation made that change
  stageMoves: DeskMetricsStageMove[] | null; // oldest first
  csatScore: number | null; // 1..5
  csatRating: string | null; // GOOD | BAD
  customFields: Record<string, string> | null; // form field name → value, except text fields; only fields with non-empty values included
  customFieldTexts?: Array<{ field: string; value: Text }>; // the text fields, whose values are sealed
  tags: Array<{ tagCategory: string; tag: string }> | null; // desk-email tags from the ticket's conversation
  /** Other tickets were merged into this one. Merged tickets are archived, so they are never rows. */
  hasMergedTickets: boolean;
}

/** Ticket metrics use current ownership; emailReplies uses the sending actor. */
export interface DeskMetricsAgentRow {
  assigneeId: string | null; // null = the Unassigned bucket
  assigneeName: string | null;
  assigned: number;
  stageCounts: Array<{ stageName: string; count: number }>;
  /** Assigned tickets now in a stage whose default status is not To Do or Started. */
  disposed: number;
  responded: number;
  resolved: number;
  reopened: number;
  avgFrtSeconds: number | null;
  avgRtSeconds: number | null;
  csatAvgScore: number | null; // 1..5
  csatScoredResponses: number;
  csatGood: number;
  csatBad: number;
  emailReplies: number;
}

export interface DeskMetricsResponse<Text = string> {
  range: { from: string; to: string }; // ISO strings, resolved from timeRange
  frt: {
    avgSeconds: number | null;
    respondedTickets: number;
  };
  rt: {
    avgSeconds: number | null;
    resolvedTickets: number;
  };
  csat: {
    avgScore: number | null; // 1..5
    scoredResponses: number;
    good: number;
    bad: number;
  };
  counts: {
    openedInRange: number;
    emailRepliesInRange: number;
    stageCounts: Array<{ stageName: string; count: number }>;
  };
  priority: Array<{ priority: string; count: number }>;
  /** Daily opened vs closed counts for the trend chart. */
  trend: Array<{ date: string; opened: number; closed: number }>;
  /** Tag category breakdown — count of distinct tickets per category. Level-1 "By Tags" chart data. */
  tagCategories: Array<{ tagCategory: string; count: number }>;
  /** Per-tag breakdown across all categories — Level-2/3 "By Tags" chart data. */
  tagBreakdown: Array<{ tag: string; tagCategory: string; count: number }>;
  tickets: DeskMetricsTicketRow<Text>[];
  agents: DeskMetricsAgentRow[];
  /**
   * Only sent to guests: what the desk owner lets them see, stored as JSON in
   * email_channel_preferences.metricsGuestVisibility. Keys: `kpi:*`, `chart:*` (tag charts use
   * `chart:tags`), `column:*`, stageCounts, ticketTable, csvDownload, moreFilters, agentsTab.
   * A key without an entry is shown. It only hides UI.
   */
  guestVisibility?: Record<string, boolean>;
}

export interface DeskMetricsPerDeskRow {
  channelId: string;
  channelName: string | null;
  avgFrtSeconds: number | null;
  respondedTickets: number;
  avgRtSeconds: number | null;
  resolvedTickets: number;
  csatAvgScore: number | null;
  csatGood: number;
  csatBad: number;
  openedInRange: number;
  emailRepliesInRange: number;
}

export type DeskMetricsSkipReason = 'not_found' | 'forbidden' | 'metrics_disabled' | 'error';

export interface DeskMetricsSkippedDesk {
  channelId: string;
  reason: DeskMetricsSkipReason;
}

export interface DeskMetricsAggregateResponse<Text = string> extends DeskMetricsResponse<Text> {
  perDesk: DeskMetricsPerDeskRow[];
  skipped: DeskMetricsSkippedDesk[];
}

export type DeskMetricKey = (typeof DESK_METRIC_KEYS)[number];

export const DEFAULT_DESK_METRIC_KEYS: DeskMetricKey[] = ['frt', 'rt', 'csat', 'counts'];

/** A metrics run with only the requested slices populated. */
export interface DeskMetricsPartial<Text = string> {
  range: { from: string; to: string };
  frt?: DeskMetricsResponse['frt'];
  rt?: DeskMetricsResponse['rt'];
  csat?: DeskMetricsResponse['csat'];
  counts?: DeskMetricsResponse['counts'];
  priority?: DeskMetricsResponse['priority'];
  trend?: DeskMetricsResponse['trend'];
  agents?: DeskMetricsAgentRow[];
  tagCategories?: DeskMetricsResponse['tagCategories'];
  tagBreakdown?: DeskMetricsResponse['tagBreakdown'];
  customFields?: DeskMetricsCustomFieldSummary[];
  customFieldBreakdown?: DeskMetricsCustomFieldBreakdown<Text>[];
  aiCategoryCounts?: DeskMetricsAiCategoryCount[];
  aiSubCategoryCounts?: DeskMetricsAiSubCategoryCount[];
  tickets?: DeskMetricsTicketRow<Text>[];
  ticketsTruncated?: boolean;
}

export interface DeskMetricsAiCategoryCount {
  aiCategory: string;
  count: number;
}

export interface DeskMetricsAiSubCategoryCount {
  aiCategory: string;
  aiSubCategory: string;
  count: number;
}

export const UNCLASSIFIED_AI_CATEGORY = 'Unclassified';

export interface DeskMetricsCustomFieldSummary {
  field: string;
  multiValue: boolean;
  ticketsWithValue: number;
  distinctValues: number;
}

/** Value distribution for one custom field across the cohort. */
export interface DeskMetricsCustomFieldBreakdown<Text = string> {
  field: string;
  multiValue: boolean;
  /** `key` is what equal values share (the hash for text); used to merge desks, not in the response. */
  values: Array<{ value: Text; tickets: number; key?: string }>;
  truncated?: boolean;
}

/** One desk the caller can read metrics for. */
export interface DeskMetricsDeskSummary {
  channelId: string;
  channelName: string | null;
  deskType: string;
  metricsEnabled: boolean;
}

export interface DeskMetricsDeskListResponse {
  desks: DeskMetricsDeskSummary[];
}

/**
 * Per-desk row on the agent-facing query response. Metric fields are optional:
 * absent means "not requested", which a hard zero cannot express.
 */
export interface DeskMetricsQueryPerDeskRow {
  channelId: string;
  channelName: string | null;
  avgFrtSeconds?: number | null;
  respondedTickets?: number;
  avgRtSeconds?: number | null;
  resolvedTickets?: number;
  csatAvgScore?: number | null;
  csatGood?: number;
  csatBad?: number;
  openedInRange?: number;
  emailRepliesInRange?: number;
}

export interface DeskMetricsQueryResponse<Text = string> extends DeskMetricsPartial<Text> {
  desks: DeskMetricsDeskSummary[];
  skipped: DeskMetricsSkippedDesk[];
  perDesk?: DeskMetricsQueryPerDeskRow[];
  notes: string[];
}

/** A ticket waiting in a group's auto-assign queue. Title and id are read by the client. */
export interface DeskAssignmentQueueItem {
  ticketId: string;
  priority: string;
  queuedAt: number;
}

export type DeskAssignmentAgentState = 'ONLINE' | 'BREAK' | 'OFFLINE' | 'INACTIVE';

/** One stretch an agent spent away, cut to the selected range. */
export interface DeskAssignmentAwayPeriod {
  kind: 'BREAK' | 'OFFLINE' | 'OTHER';
  from: number;
  to: number;
  /** It began before the range, so `from` is the range start and not when it really began. */
  startedBeforeRange: boolean;
  /** Still running: `to` is now, not an end. */
  ongoing: boolean;
}

export interface DeskAssignmentAgentRow {
  userId: string;
  name: string | null;
  /** INACTIVE: switched off for this group without a Break or Offline. */
  state: DeskAssignmentAgentState;
  /** When a Break ends; null otherwise. */
  breakUntil: number | null;
  openOnDesk: number;
  /** Open tickets across the whole group: what the group's limit counts. */
  openInGroup: number;
  /** Tickets of this desk given to the agent in the range. */
  assignedInRange: number;
  breakSeconds: number;
  offlineSeconds: number;
  /** Away with no recorded type: switched off by an admin, or paused before types were recorded. */
  otherAwaySeconds: number;
  /** Oldest first; the latest 200. */
  awayPeriods: DeskAssignmentAwayPeriod[];
}

export interface DeskAssignmentGroup {
  userGroupId: string;
  name: string;
  maxWorkload: number | null;
  /** Tickets of this priority and above are assigned past the limit; null when not set. */
  overLimitPriority: string | null;
  waiting: {
    total: number;
    oldestQueuedAt: number | null;
    byPriority: Array<{ priority: string; count: number }>;
    items: DeskAssignmentQueueItem[];
  };
  agents: DeskAssignmentAgentRow[];
}

/** GET /channels/:channelId/metrics/assignment */
export interface DeskAssignmentOverview {
  range: { from: string; to: string };
  groups: DeskAssignmentGroup[];
}

/**
 * GET /channels/:channelId/metrics/agent-hours: tickets resolved or closed on one day, by agent
 * and by hour of that day (index 0 is the hour from `dayStartMs`).
 */
export interface DeskAgentHours {
  dayStartMs: number;
  agents: Array<{
    /** null: closed by an automation. */
    userId: string | null;
    name: string | null;
    /** The agent's user groups among those that handle the desk. */
    groupName: string | null;
    hours: number[];
    total: number;
    previousDayTotal: number;
    previousWeekTotal: number;
  }>;
}
