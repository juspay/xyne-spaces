export const CALL_AUDIT_TRACK = 'Call_Audit';

/**
 * Room under the last thing on a page. On a narrow screen the app's navigation bar floats over the
 * bottom of the page, and would cover it.
 */
export const ROOM_FOR_PHONE_NAV = 'max-[699px]:pb-[calc(85px+env(safe-area-inset-bottom))]';

/** The column in the middle that a page's content keeps to. */
export const PAGE_COLUMN = 'mx-auto flex w-full max-w-[800px] flex-col px-4 md:px-6';

/** How often results are read again while calls are being checked. */
export const POLL_MS = 4_000;

/** How many of an agent's latest calls can be picked, as the URL keeps it. */
export const CALLS_PER_AGENT = ['10', '25', '50', '100'] as const;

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
