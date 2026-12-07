import type { DeskMetricsStageMove, DeskMetricsTicketRow } from '@xyne/shared';

/** Elapsed time as hh:mm:ss; hours run past 24, so a day and a half is 36:00:00. */
export const formatHms = (seconds: number | null): string => {
  if (seconds === null || !Number.isFinite(seconds)) return '—';
  const total = Math.max(0, Math.round(seconds));
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
};

/** One column for the per-primary-issue "sub issue: …" form fields. */
export const SUB_ISSUE_COLUMN = 'Sub Issue';

// The colon is required, so fields like "Sub Issue Notes" keep their own column.
const SUB_ISSUE_FIELD = /^\s*sub[\s_-]*issue\s*:/i;

export const isSubIssueField = (field: string): boolean => SUB_ISSUE_FIELD.test(field);

const fieldNames = (tickets: DeskMetricsTicketRow[]): Set<string> =>
  new Set(tickets.flatMap(ticket => Object.keys(ticket.customFields ?? {})));

/** Custom-field columns, sorted, with every sub-issue field folded into one. */
export const customFieldColumns = (tickets: DeskMetricsTicketRow[]): string[] =>
  [
    ...new Set(
      [...fieldNames(tickets)].map(field => (isSubIssueField(field) ? SUB_ISSUE_COLUMN : field)),
    ),
  ].sort();

/** The sub-issue fields behind SUB_ISSUE_COLUMN, for per-field guest visibility. */
export const subIssueFields = (tickets: DeskMetricsTicketRow[]): string[] =>
  [...fieldNames(tickets)].filter(isSubIssueField).sort();

/** "sub issue: Driver Related" → "Driver Related". */
const subIssueBranch = (field: string): string => field.replace(SUB_ISSUE_FIELD, '').trim();

/** A column's value; the sub-issue column joins every set sub-issue field the viewer may see. */
export const customFieldValue = (
  customFields: Record<string, string> | null,
  column: string,
  canSeeField: (field: string) => boolean = () => true,
): string => {
  if (column !== SUB_ISSUE_COLUMN) return customFields?.[column] ?? '';
  const set = Object.keys(customFields ?? {})
    .filter(field => isSubIssueField(field) && canSeeField(field))
    .sort()
    .map(field => ({ field, value: customFields?.[field]?.trim() ?? '' }))
    .filter(({ value }) => value !== '');
  // One value matches the Primary Issue column; with several, name each one's branch.
  if (set.length === 1) return set[0]!.value;
  return set.map(({ field, value }) => `${subIssueBranch(field)}: ${value}`).join('; ');
};

/** "OPEN → IN_PROGRESS". */
export const stageMoveLabel = (move: DeskMetricsStageMove): string => `${move.from} → ${move.to}`;

/** How many "Move N" column groups the tickets need: the most moves on any one ticket. */
export const maxStageMoves = (tickets: DeskMetricsTicketRow[]): number =>
  tickets.reduce((max, ticket) => Math.max(max, ticket.stageMoves?.length ?? 0), 0);

/** "Move 1", "Move 1 By", "Move 1 At", "Move 1 Duration", "Move 2", … (Duration: time in `from`). */
export const stageMoveHeaders = (count: number): string[] =>
  Array.from({ length: count }, (_, i) => i + 1).flatMap(n => [
    `Move ${n}`,
    `Move ${n} By`,
    `Move ${n} At`,
    `Move ${n} Duration`,
  ]);
