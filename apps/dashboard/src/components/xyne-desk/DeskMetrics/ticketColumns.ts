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

/**
 * Stages the tickets were moved into, one column group each: the board's order first, so the
 * groups read as one flow, then stages only another selected desk has, as first seen.
 */
export const movedIntoStages = (
  tickets: DeskMetricsTicketRow[],
  boardOrder: readonly string[],
): string[] => {
  const seen = new Set<string>();
  for (const ticket of tickets) for (const move of ticket.stageMoves ?? []) seen.add(move.to);
  return [
    ...boardOrder.filter(stage => seen.has(stage)),
    ...[...seen].filter(stage => !boardOrder.includes(stage)),
  ];
};

// Date and time get a column each, in the table and its CSV export alike. Fixed locales, so
// every viewer gets the same "22/11/2026" and "7:58 PM" (in their own time zone).

/** "22/11/2026" */
export const formatTicketDate = (epochMs: number): string =>
  new Date(epochMs).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });

/** "7:58 PM" */
export const formatTicketTime = (epochMs: number): string =>
  new Date(epochMs).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/** "IN_PROGRESS Date", "IN_PROGRESS Timestamp", "IN_PROGRESS Duration", … (Duration: time in the stage before). */
export const stageMoveHeaders = (stages: readonly string[]): string[] =>
  stages.flatMap(stage => [`${stage} Date`, `${stage} Timestamp`, `${stage} Duration`]);

/** One stage's cells (date, time, duration) from the move into it; dashes if the ticket never entered it. */
export const stageMoveCells = (move: DeskMetricsStageMove | undefined): string[] =>
  move
    ? [formatTicketDate(move.at), formatTicketTime(move.at), formatHms(move.seconds)]
    : ['—', '—', '—'];

/** Who moved the ticket into its current stage, that stage, and when. */
export const DISPOSED_HEADERS = [
  'Disposed Name',
  'Disposed',
  'Disposed Date',
  'Disposed Timestamp',
] as const;

/** The latest move into `stage`: a reopened ticket can enter the same stage again. */
export const lastMoveInto = (
  moves: readonly DeskMetricsStageMove[] | null,
  stage: string,
): DeskMetricsStageMove | undefined => [...(moves ?? [])].reverse().find(move => move.to === stage);

/**
 * The DISPOSED_HEADERS cells, from the latest move into the ticket's current stage. A ticket
 * still in the stage it was created in has no such move, so only its stage is filled.
 */
export const disposedCells = (ticket: DeskMetricsTicketRow): string[] => {
  const move = ticket.stageName ? lastMoveInto(ticket.stageMoves, ticket.stageName) : undefined;
  return [
    move?.by ?? '—',
    ticket.stageName ?? '—',
    move ? formatTicketDate(move.at) : '—',
    move ? formatTicketTime(move.at) : '—',
  ];
};
