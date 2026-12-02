import type { UnreadableKind } from '../enc-contracts/unreadable-kind.js';
import { schema, type Schema } from './schema.js';

type Tables = Schema['tables'];

/** The kind of value a Zero column type holds; never for the types encryption does not cover. */
type KindOfColumnType<Ty> = Ty extends 'json' ? 'json' : Ty extends 'string' ? 'string' : never;

/** The kind of value column `C` of Zero table `T` holds, from its schema type. */
export type ColumnKind<T extends keyof Tables, C extends keyof Tables[T]['columns']> = Tables[T]['columns'][C] extends {
  type: infer Ty;
}
  ? KindOfColumnType<Ty>
  : never;

/** The kind of value a Zero column holds, by its schema type; undefined for an unknown column or another type. */
export function zeroColumnKind(table: string, column: string): UnreadableKind | undefined {
  const tables = schema.tables as unknown as Record<string, { columns: Record<string, { type: string } | undefined> } | undefined>;
  const type = tables[table]?.columns[column]?.type;
  return type === 'json' ? 'json' : type === 'string' ? 'string' : undefined;
}
