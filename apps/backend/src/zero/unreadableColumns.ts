import type { Schema } from '@xyne/shared';
import { UNREADABLE_ZERO_COLUMNS as CONTRACT_UNREADABLE_COLUMNS } from '@xyne/spec';

type Tables = Schema['tables'];
type ColumnOf<T extends keyof Tables> = Extract<keyof Tables[T]['columns'], string>;

/**
 * Per Zero table, the columns a mutator defined with defineContractMutator reads as
 * `UnreadableString`: it can carry them, it cannot read them. The list is in @xyne/spec
 * (core/columns.ts); checked here against the Zero schema: a table or column name that is
 * not in it is a compile error. Every other column passes through.
 */
export const UNREADABLE_ZERO_COLUMNS = CONTRACT_UNREADABLE_COLUMNS satisfies { readonly [T in keyof Tables]?: readonly ColumnOf<T>[] } & {
  readonly [T in Exclude<keyof typeof CONTRACT_UNREADABLE_COLUMNS, keyof Tables>]: never;
};

/** The unreadable columns of table `T`; `never` for a table with none. */
export type UnreadableColumn<T> = T extends keyof typeof UNREADABLE_ZERO_COLUMNS
  ? (typeof UNREADABLE_ZERO_COLUMNS)[T][number]
  : never;

/** The unreadable columns of a table at runtime; empty for a table with none. */
export function unreadableColumnsOf(table: string): readonly string[] {
  return (UNREADABLE_ZERO_COLUMNS as Partial<Record<string, readonly string[]>>)[table] ?? [];
}
