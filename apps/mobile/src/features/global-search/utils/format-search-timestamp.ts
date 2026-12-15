/**
 * Vespa's `createdAtTimestamp` is epoch ms and preferred. The backend's
 * `metadata.timestamp` is a UTC wall-clock string with no zone marker, so it is tagged
 * as UTC before parsing or it would be read as local time. Dashboard does the same.
 */

export function formatSearchResultTimestamp(options: {
  createdAtTimestamp?: number | undefined;
  metadataTimestamp?: string | undefined;
  /** "23 Nov" (with the year when it isn't this one), without the time. */
  dateOnly?: boolean;
}): string {
  const { createdAtTimestamp, metadataTimestamp, dateOnly = false } = options;
  const formatLocalDateTime = (date: Date): string => formatLocal(date, dateOnly);

  if (typeof createdAtTimestamp === 'number' && Number.isFinite(createdAtTimestamp)) {
    const date = new Date(createdAtTimestamp);
    if (!Number.isNaN(date.getTime())) {
      return formatLocalDateTime(date);
    }
  }

  if (!metadataTimestamp) return '';

  // Backend stores UTC wall-clock via toLocaleString(..., { timeZone: 'UTC' }).
  // Append " UTC" so Date parses it as UTC (dashboard utcToIst does the same).
  const parsed = new Date(
    /(?:UTC|Z|GMT|[+-]\d{2}:?\d{2})$/i.test(metadataTimestamp.trim())
      ? metadataTimestamp
      : `${metadataTimestamp} UTC`,
  );
  if (!Number.isNaN(parsed.getTime())) return formatLocalDateTime(parsed);
  // Hermes cannot parse "Dec 11, 2026, 2:39 PM UTC" (what files carry), so read
  // that shape by hand rather than show the server's UTC clock as is.
  const wallClock = parseUtcWallClock(metadataTimestamp);
  return wallClock ? formatLocalDateTime(wallClock) : metadataTimestamp;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "Dec 11, 2026, 2:39 PM", read as UTC; null for any other shape. */
function parseUtcWallClock(value: string): Date | null {
  const match = /^([A-Za-z]{3})\w* (\d{1,2}), (\d{4}),? (\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(
    value.trim(),
  );
  if (!match) return null;
  const [, monthName, day, year, hour, minute, meridiem] = match;
  const month = MONTHS.indexOf(monthName!.toLowerCase());
  if (month < 0) return null;
  const hours = (Number(hour) % 12) + (meridiem!.toUpperCase() === 'PM' ? 12 : 0);
  return new Date(Date.UTC(Number(year), month, Number(day), hours, Number(minute)));
}

function formatLocal(date: Date, dateOnly: boolean): string {
  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();

  return date.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
    ...(dateOnly ? {} : { hour: 'numeric', minute: '2-digit', hour12: true }),
  });
}
