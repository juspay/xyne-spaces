import type { CallRange } from '@/services/clients/callAuditApi';

export const CALL_AUDIT_TRACK = 'Call_Audit';

/**
 * Room under the last thing on a page. On a narrow screen the app's navigation bar floats over the
 * bottom of the page, and would cover it.
 */
export const ROOM_FOR_PHONE_NAV = 'max-[699px]:pb-[calc(85px+env(safe-area-inset-bottom))]';

/** How often results are read again while calls are being checked. */
export const POLL_MS = 4_000;

/** What the "Calls" picker offers. `key` is what the URL keeps. */
export const CALL_RANGES: { key: string; label: string; range: CallRange }[] = [
  { key: '10-calls', label: 'Last 10 calls per agent', range: { last: 10, unit: 'calls' } },
  { key: '25-calls', label: 'Last 25 calls per agent', range: { last: 25, unit: 'calls' } },
  { key: '50-calls', label: 'Last 50 calls per agent', range: { last: 50, unit: 'calls' } },
  { key: '7-days', label: 'Last 7 days', range: { last: 7, unit: 'days' } },
  { key: '30-days', label: 'Last 30 days', range: { last: 30, unit: 'days' } },
  { key: '90-days', label: 'Last 90 days', range: { last: 90, unit: 'days' } },
];

export const DEFAULT_CALL_RANGE = CALL_RANGES[0]!;

export const pluralize = (count: number, noun: string): string =>
  `${count} ${count === 1 ? noun : `${noun}s`}`;

/** Whether an API call failed with this HTTP status. */
export const failedWith = (error: unknown, status: number): boolean =>
  (error as { status?: number } | null)?.status === status;

/** The item with this id, or the only one there is. */
export function pickById<T extends { id: string }>(
  items: T[] | undefined,
  id: string | null,
): T | undefined {
  return items?.find(item => item.id === id) ?? (items?.length === 1 ? items[0] : undefined);
}
