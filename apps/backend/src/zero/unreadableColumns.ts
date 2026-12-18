import type { Schema } from '@xyne/shared';
import type { z } from 'zod';
import {
  UNREADABLE_ZERO_COLUMNS as CONTRACT_UNREADABLE_COLUMNS,
  UNREADABLE_ZERO_JSON_COLUMNS as CONTRACT_UNREADABLE_JSON_COLUMNS,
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

/** The json columns of Zero table `T` (Json and text[] columns both replicate as json). */
type JsonColumnOf<T extends keyof Tables> = {
  [C in ColumnOf<T>]: Tables[T]['columns'][C] extends { type: 'json' } ? C : never;
}[ColumnOf<T>];

type ShapeKeys<S> = S extends { shape: infer Shape } ? keyof Shape : never;

/** `L` (UNREADABLE_ZERO_JSON_COLUMNS) as long as every table is one and every column one of its json columns. */
type CheckedJsonColumns<L> = {
  readonly [T in keyof L]: T extends keyof Tables
    ? [Exclude<ShapeKeys<L[T]>, JsonColumnOf<T>>] extends [never]
      ? L[T]
      : `${T}: ${Exclude<ShapeKeys<L[T]>, JsonColumnOf<T>> & string} is not a json column`
    : `${T & string} is not a Zero table`;
};

/**
 * Per Zero table, the schema of its json columns with unreadable strings inside (the same as
 * UNREADABLE_PRISMA_JSON_COLUMNS has for its model), checked against the Zero schema: a table that
 * does not exist, or a column that is not a json one, is a compile error.
 */
export const UNREADABLE_ZERO_JSON_COLUMNS = CONTRACT_UNREADABLE_JSON_COLUMNS satisfies CheckedJsonColumns<typeof CONTRACT_UNREADABLE_JSON_COLUMNS>;

/** The columns of table `T` with unreadable strings inside; `never` for a table with none. */
export type UnreadableJsonColumn<T> = T extends keyof typeof UNREADABLE_ZERO_JSON_COLUMNS
  ? keyof z.output<(typeof UNREADABLE_ZERO_JSON_COLUMNS)[T]> & string
  : never;

/** Column `C` of table `T` as read: its schema's output, an UnreadableString at each declared leaf. */
export type UnreadableJsonColumnValue<T, C> = T extends keyof typeof UNREADABLE_ZERO_JSON_COLUMNS
  ? C extends keyof z.output<(typeof UNREADABLE_ZERO_JSON_COLUMNS)[T]>
    ? z.output<(typeof UNREADABLE_ZERO_JSON_COLUMNS)[T]>[C]
    : never
  : never;
