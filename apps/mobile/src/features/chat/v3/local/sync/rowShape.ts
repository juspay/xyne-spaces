import { schema } from '@xyne/shared';

type Raw = Record<string, unknown>;
type Shape = { columns: Set<string>; keys: string[]; related: Record<string, string> };

const tables = schema.tables as unknown as Record<string, { columns: Record<string, unknown> }>;
const relationships = schema.relationships as unknown as Record<
  string,
  Record<string, readonly { destSchema: string }[]>
>;

// Keys sorted all the way down, so key order never makes two copies differ.
const sorted = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sorted);
  if (!value || typeof value !== 'object') return value;
  const row = value as Raw;
  return Object.fromEntries(
    Object.keys(row)
      .sort()
      .map(key => [key, sorted(row[key])]),
  );
};

// Each table's columns and relationships, in the order a shaped row lists them; built once.
const shapes = new Map<string, Shape | null>();
const shapeOf = (table: string): Shape | null => {
  let shape = shapes.get(table);
  if (shape === undefined) {
    const columns = tables[table]?.columns;
    const related = Object.fromEntries(
      Object.entries(relationships[table] ?? {}).flatMap(([name, hops]) => {
        const dest = hops.at(-1)?.destSchema;
        return dest ? [[name, dest]] : [];
      }),
    );
    shape = columns
      ? {
          columns: new Set(Object.keys(columns)),
          keys: [...Object.keys(columns), ...Object.keys(related)].sort(),
          related,
        }
      : null;
    shapes.set(table, shape);
  }
  return shape;
};

function shaped(value: unknown, table: string): unknown {
  if (Array.isArray(value)) return value.map(item => shaped(item, table));
  const shape = shapeOf(table);
  if (!shape || !value || typeof value !== 'object') return sorted(value);
  const row = value as Raw;
  const out: Raw = {};
  for (const key of shape.keys) {
    const dest = shape.related[key];
    if (dest && !shape.columns.has(key)) {
      if (key in row) out[key] = shaped(row[key], dest);
    } else {
      out[key] = key in row ? sorted(row[key]) : null;
    }
  }
  return out;
}

/**
 * A row's JSON in the shape this build's Zero schema gives it, whatever fetched it: the table's
 * columns (null when the server left one out) and the relationships it carries, shaped the same
 * way, keys in one order. A column this build does not know is dropped, as nothing here reads it.
 * The server's HTTP fallback orders keys differently and can disagree with zero-cache on which
 * columns it sends (each deploys on its own); without this, the live query's first answer
 * differs from every fetched row and rewrites them all.
 */
export const zeroShapedJson = (row: unknown, table: string): string =>
  JSON.stringify(shaped(row, table));
