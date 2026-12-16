/** Readers of the untyped rows the resolver is handed (stored, fetched or snapshot). */
export const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

export const str = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

export const positive = (value: unknown): number | null => {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim().length > 0
        ? Number(value)
        : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

export const snapshotCreatedAt = (rows: readonly unknown[], messageId: string): number => {
  for (const value of rows) {
    const row = asRecord(value);
    if (!row) {
      continue;
    }
    const matches =
      str(row['messageId']) === messageId || str(row['initialMessageId']) === messageId;
    const createdAt = positive(row['createdAt']);
    if (matches && createdAt !== null) {
      return createdAt;
    }
  }
  return 0;
};

export const newestSnapshotCreatedAt = (rows: readonly unknown[]): number => {
  let newest = 0;
  for (const value of rows) {
    const createdAt = positive(asRecord(value)?.['createdAt']);
    if (createdAt !== null && createdAt > newest) {
      newest = createdAt;
    }
  }
  return newest;
};

export const ticketIdOf = (conversation: Record<string, unknown> | null): string | null => {
  if (!conversation) {
    return null;
  }
  const nested = asRecord(conversation['ticket']);
  return str(conversation['ticketId']) ?? str(nested?.['id']);
};

export const parentMessageIdOf = (conversation: Record<string, unknown> | null): string | null =>
  str(conversation?.['parentMessageId']);
