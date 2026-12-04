import type { ReadonlyJSONValue } from '@rocicorp/zero';
import type { UnreadableKind, UnreadableValue } from '../enc-contracts/unreadable-kind.js';
import { schema, type Schema } from './schema.js';

type Tables = Schema['tables'];

/**
 * The kind of value a Zero column holds: `string` for `string()`, `json` for `json<Shape>()`.
 * Never for the types encryption does not cover, and for a `json()` column that does not declare
 * its shape (its values would have no type to read them by).
 */
type KindOfColumn<Col> = Col extends { type: 'string' }
  ? 'string'
  : Col extends { type: 'json'; customType: infer V }
    ? [ReadonlyJSONValue] extends [V]
      ? never
      : 'json'
    : never;

/** The kind of value column `C` of Zero table `T` holds, from its schema type. */
export type ColumnKind<T extends keyof Tables, C extends keyof Tables[T]['columns']> = KindOfColumn<Tables[T]['columns'][C]>;

/** The type of value column `C` of Zero table `T` holds: `string`, or the shape its `json<Shape>()` declares. */
export type ColumnValue<T extends keyof Tables, C extends keyof Tables[T]['columns']> = Tables[T]['columns'][C] extends {
  customType: infer V extends UnreadableValue;
}
  ? V
  : never;

/** The kind of value a Zero column holds, by its schema type; undefined for an unknown column or another type. */
export function zeroColumnKind(table: string, column: string): UnreadableKind | undefined {
  const tables = schema.tables as unknown as Record<string, { columns: Record<string, { type: string } | undefined> } | undefined>;
  const type = tables[table]?.columns[column]?.type;
  return type === 'json' ? 'json' : type === 'string' ? 'string' : undefined;
}
