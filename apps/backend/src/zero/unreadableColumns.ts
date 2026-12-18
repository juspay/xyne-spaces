import type { Schema } from '@xyne/shared';
import {
  UNREADABLE_ZERO_COLUMNS as CONTRACT_UNREADABLE_COLUMNS,
  UNREADABLE_ZERO_JSON_COLUMNS as CONTRACT_UNREADABLE_JSON_COLUMNS,
  type UnreadableString,
} from '@xyne/spec';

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

/** Per Zero table, its JSON columns with unreadable text inside, checked against the Zero schema like UNREADABLE_ZERO_COLUMNS. */
export const UNREADABLE_ZERO_JSON_COLUMNS = CONTRACT_UNREADABLE_JSON_COLUMNS satisfies {
  readonly [T in keyof Tables]?: { shape: { readonly [C in ColumnOf<T>]?: unknown } };
} & { readonly [T in Exclude<keyof typeof CONTRACT_UNREADABLE_JSON_COLUMNS, keyof Tables>]: never };

/** The JSON columns of table `T` with unreadable text inside; `never` for a table with none. */
export type UnreadableJsonColumn<T> = T extends keyof typeof UNREADABLE_ZERO_JSON_COLUMNS
  ? keyof (typeof UNREADABLE_ZERO_JSON_COLUMNS)[T]['shape']
  : never;

/** A JSON column's value with its unreadable text as boxes, as it is read. */
export type UnreadableJsonValue = string | number | boolean | null | UnreadableString | UnreadableJsonValue[] | { [key: string]: UnreadableJsonValue };
