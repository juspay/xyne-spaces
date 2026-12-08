import type { Schema } from '@xyne/shared';
import { UNREADABLE_COLUMNS as CONTRACT_UNREADABLE_COLUMNS, UNREADABLE_ON_ROW as CONTRACT_UNREADABLE_ON_ROW } from '@xyne/spec';

type Tables = Schema['tables'];
type ColumnOf<T extends keyof Tables> = Extract<keyof Tables[T]['columns'], string>;

/**
 * Per Zero table, the columns a mutator defined with defineContractMutator reads as
 * `UnreadableString`: it can carry them, it cannot read them. The list is in @xyne/spec
 * (core/columns.ts); checked here against the Zero schema: a table or column name that is
 * not in it is a compile error. Every other column passes through.
 */
export const UNREADABLE_COLUMNS = CONTRACT_UNREADABLE_COLUMNS satisfies { readonly [T in keyof Tables]?: readonly ColumnOf<T>[] } & {
  readonly [T in Exclude<keyof typeof CONTRACT_UNREADABLE_COLUMNS, keyof Tables>]: never;
};

/** The unreadable columns of table `T`; `never` for a table with none. */
export type UnreadableColumn<T> = T extends keyof typeof UNREADABLE_COLUMNS
  ? (typeof UNREADABLE_COLUMNS)[T][number]
  : never;

/** The unreadable columns of a table at runtime; empty for a table with none. */
export function unreadableColumnsOf(table: string): readonly string[] {
  return (UNREADABLE_COLUMNS as Partial<Record<string, readonly string[]>>)[table] ?? [];
}

/**
 * Columns unreadable on some rows only, by a value of the same row (the Prisma side's
 * SEALED_ON_ROW): `ticket_activities.value` is plain JSON except on DESCRIPTION rows, where it is
 * the whole old/new description JSON encrypted once. Listed in @xyne/spec (core/columns.ts).
 */
export const UNREADABLE_ON_ROW = CONTRACT_UNREADABLE_ON_ROW;

/** The column of `row` (of `table`) that is unreadable on this row only, if any. */
export function unreadableOnRowColumn(table: string, row: Record<string, unknown>): string | undefined {
  const rule = UNREADABLE_ON_ROW[table];
  if (!rule) return undefined;
  return Object.entries(rule.when).every(([field, value]) => row[field] === value) ? rule.column : undefined;
}
