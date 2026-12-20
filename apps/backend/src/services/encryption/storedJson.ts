/**
 * Strings encrypted at rest inside Json and text[] columns. The encrypted-fields config names
 * them by path (`actions[].label`, `config.a.b`, `tags[]`), as it names a column encrypted whole
 * by the column's name. The two places that encrypt a write, the Prisma extension and the Zero
 * interceptor, find a write's plaintext at those paths with this and put its ciphertext back, so
 * both store a value the same way; the encrypting itself is theirs, in the same `encryptBatch` a
 * whole column goes through. Only the configured paths are walked: a column without one is not
 * looked into.
 */
import { Prisma } from '@prisma/client';
import { isCiphertextValue } from '@xyne/shared';
import { type RequestFieldPath, type StoredPaths, coversPath, formatRequestPath, isStoredPath, mapAtPath, storedPaths } from '@xyne/spec';

const NESTED = new WeakMap<readonly string[], StoredPaths>();
const WHOLE = new WeakMap<readonly string[], readonly string[]>();

/** The config's paths into columns, by column; built once per config snapshot. */
export function nestedPathsOf(fields: readonly string[]): StoredPaths {
  let paths = NESTED.get(fields);
  if (!paths) {
    paths = storedPaths(fields.filter(isStoredPath));
    NESTED.set(fields, paths);
  }
  return paths;
}

/** The config's columns encrypted whole (the fields that are not paths); built once per config snapshot. */
export function wholeFieldsOf(fields: readonly string[]): readonly string[] {
  let whole = WHOLE.get(fields);
  if (!whole) {
    whole = fields.some(isStoredPath) ? fields.filter((field) => !isStoredPath(field)) : fields;
    WHOLE.set(fields, whole);
  }
  return whole;
}

/** Per table, its String[] columns: an update of one may come as Prisma's `{ set }` or `{ push }`. */
const LIST_COLUMNS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Prisma.dmmf.datamodel.models.map((model) => [
    model.dbName ?? model.name,
    new Set(model.fields.filter((field) => field.kind === 'scalar' && field.isList).map((field) => field.name)),
  ]),
);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

/** Text still to encrypt: a non-empty string that is not ciphertext already. */
const isPlain = (leaf: unknown): leaf is string => typeof leaf === 'string' && leaf.length > 0 && !isCiphertextValue(leaf);

/** One column of a write with strings still to encrypt. */
export type NestedColumnToEncrypt = {
  column: string;
  /** The column's plain strings at its configured paths, in order. */
  texts: string[];
  /** The column's value with each of `texts` replaced by its ciphertext, given in the same order. */
  withCiphertexts(ciphertexts: readonly string[]): unknown;
};

/**
 * What a write of `column` holds: the value itself or, for a text[] column, the array of
 * Prisma's `{ set: [...] }` / `{ push: x | [...] }`, and how to put it back.
 */
export function writtenValue(table: string, column: string, value: unknown): { inner: unknown; rebuild: (inner: unknown) => unknown } {
  if (LIST_COLUMNS.get(table)?.has(column) && isPlainObject(value)) {
    if ('set' in value) return { inner: value.set, rebuild: (inner) => ({ ...value, set: inner }) };
    if ('push' in value) {
      const one = !Array.isArray(value.push);
      return { inner: one ? [value.push] : value.push, rebuild: (inner) => ({ ...value, push: one ? (inner as unknown[])[0] : inner }) };
    }
  }
  return { inner: value, rebuild: (inner) => inner };
}

/**
 * The columns of `record` (one row about to be written to `table`) with plain strings at the
 * paths `fields` (the table's encrypted-fields config) names. Ciphertext already there stays as
 * it is. A configured path holds a string or null: anything else there is refused, as it could
 * not be stored encrypted.
 */
export function nestedColumnsToEncrypt(table: string, record: Record<string, unknown>, fields: readonly string[]): NestedColumnToEncrypt[] {
  const nested = nestedPathsOf(fields);
  const out: NestedColumnToEncrypt[] = [];
  if (nested.size === 0) return out;
  for (const [column, paths] of nested) {
    const value = record[column];
    if (value === undefined || value === null) continue;
    const { inner, rebuild } = writtenValue(table, column, value);
    const texts: string[] = [];
    for (const path of paths) mapAtPath(inner, path.slice(1), (leaf) => collect(table, path, leaf, texts));
    if (texts.length === 0) continue;
    out.push({
      column,
      texts,
      withCiphertexts(ciphertexts) {
        if (ciphertexts.length !== texts.length) {
          throw new Error(`${table}.${column}: ${texts.length} texts to encrypt, ${ciphertexts.length} ciphertexts`);
        }
        let at = 0;
        let sealed = inner;
        for (const path of paths) sealed = mapAtPath(sealed, path.slice(1), (leaf) => (isPlain(leaf) ? ciphertexts[at++] : leaf));
        return rebuild(sealed);
      },
    });
  }
  return out;
}

function collect(table: string, path: RequestFieldPath, leaf: unknown, texts: string[]): unknown {
  if (leaf === null || leaf === undefined) return leaf;
  if (typeof leaf !== 'string') {
    throw new Error(`${table}.${formatRequestPath(path)} is encrypted at rest, so it holds a string or null, not ${Array.isArray(leaf) ? 'an array' : typeof leaf}`);
  }
  if (isPlain(leaf)) texts.push(leaf);
  return leaf;
}

/** The text[] filters that compare the elements. */
const LIST_COMPARISONS = new Set(['has', 'hasSome', 'hasEvery', 'equals']);

/**
 * Whether a Prisma filter on `column` would compare encrypted strings: on a text[] column, one
 * that compares its elements; on a Json column, one without a `path` (it compares the whole
 * value), or with a `path` at, above or under a configured one. Null checks are the caller's.
 */
export function nestedFilterReadsCiphertext(table: string, column: string, filter: unknown, fields: readonly string[]): boolean {
  const paths = nestedPathsOf(fields).get(column);
  if (!paths) return false;
  if (LIST_COLUMNS.get(table)?.has(column)) return isPlainObject(filter) && Object.keys(filter).some((op) => LIST_COMPARISONS.has(op));
  const path = isPlainObject(filter) && Array.isArray(filter.path) ? filter.path.map(String) : undefined;
  if (!path) return true;
  // A Prisma Json path names array elements by index; a configured path by `[]`.
  const at = [column, ...path.map((segment) => (/^\d+$/.test(segment) ? '[]' : segment))];
  return paths.some((configured) => coversPath(configured, at) || coversPath(at, configured));
}
