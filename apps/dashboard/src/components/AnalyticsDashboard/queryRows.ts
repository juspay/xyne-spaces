export type QueryRow = Record<string, unknown>;

export interface QueryText {
  row: number;
  field: string;
  value: string;
}

export interface QueryOrder {
  field: string;
  direction: 'ASC' | 'DESC';
}

/** Same order as the server gives rows it can read: empty values last going up, first going down. */
function compareRows(a: QueryRow, b: QueryRow, orderBy: QueryOrder[]): number {
  for (const { field, direction } of orderBy) {
    const sign = direction === 'ASC' ? 1 : -1;
    const left = (a[field] ?? null) as string | number | boolean | null;
    const right = (b[field] ?? null) as string | number | boolean | null;
    if (left === null && right === null) continue;
    if (left === null) return sign;
    if (right === null) return -sign;
    const comparison =
      typeof left === 'number' && typeof right === 'number'
        ? left - right
        : String(left).localeCompare(String(right));
    if (comparison !== 0) return comparison * sign;
  }
  return 0;
}

/**
 * Puts the text values, which come apart from their rows (they are sealed from the server), back.
 * The server can't order rows by them, so that is done here too.
 */
export function withTexts(
  rows: QueryRow[],
  texts: QueryText[] | undefined,
  orderBy: QueryOrder[] | undefined,
): QueryRow[] {
  if (!texts?.length) return rows;
  const filled = rows.map(row => ({ ...row }));
  for (const { row, field, value } of texts) {
    const target = filled[row];
    if (target) target[field] = value;
  }
  const textFields = new Set(texts.map(text => text.field));
  if (!orderBy?.some(order => textFields.has(order.field))) return filled;
  return filled.sort((a, b) => compareRows(a, b, orderBy));
}
