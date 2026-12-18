// Strings stored encrypted inside a Json or text[] column, named by path as a request rule names
// fields (core/request-paths.ts): `actions[].label` is the `label` of every element of the
// `actions` column, `config.a.b` one leaf of a Json object, `tags[]` every element of a text[]
// column. A path's first name is its column.
//
// A model declares the paths that may hold one with an object schema, a field per column and
// unreadableString() at each such leaf (UNREADABLE_PRISMA_JSON_COLUMNS): the schema gives the
// types (an UnreadableString at exactly those leaves, every other value as it is), and the
// backend boxes those leaves on read. Which of them are encrypted at rest is the encryption
// config's, which names them by the same paths.
import { type RequestFieldPath, mapAtPath, parseRequestPath, requestPathsOf } from './request-paths.js';

/** Paths into a row's columns, by column; each path starts with its column's name. */
export type StoredPaths = ReadonlyMap<string, readonly RequestFieldPath[]>;

/** Whether a field of the encryption config is a path into a column rather than a column's name. */
export function isStoredPath(field: string): boolean {
  return field.includes('.') || field.includes('[');
}

/** `paths` (`actions[].label`, `tags[]`) by column, each once. Throws on one that is not a path. */
export function storedPaths(paths: readonly string[]): StoredPaths {
  const byColumn = new Map<string, RequestFieldPath[]>();
  const seen = new Set<string>();
  for (const field of paths) {
    const path = parseRequestPath(field);
    if (!path) throw new Error(`"${field}" is not a path into a column (a.b, items[].label, tags[])`);
    if (seen.has(field)) continue;
    seen.add(field);
    const list = byColumn.get(path[0]!) ?? [];
    list.push(path);
    byColumn.set(path[0]!, list);
  }
  return byColumn;
}

/**
 * The paths `schema` (one field per column) marks with unreadableString(), and what it cannot
 * name (an unreadableString() inside a record, a mixed union, ...).
 */
export function declaredStoredPaths(schema: unknown): { paths: string[]; problems: string[] } {
  const { unreadable, problems } = requestPathsOf(schema);
  return { paths: unreadable, problems };
}

/**
 * `value` (column `column`'s) with `fn` applied to what sits at each of the column's paths,
 * every element at `[]`. Only those paths are walked: containers on them are copied, the rest of
 * the value is kept as it is, and the input is untouched.
 */
export function mapStoredPaths(paths: StoredPaths, column: string, value: unknown, fn: (leaf: unknown) => unknown): unknown {
  const list = paths.get(column);
  if (!list) return value;
  let out = value;
  for (const path of list) out = mapAtPath(out, path.slice(1), fn);
  return out;
}
