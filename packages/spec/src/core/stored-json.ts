// The text encrypted inside a JSON column, by the rules a request body has (core/request-paths.ts):
// the column's schema marks it with unreadableString(), requestPathsOf turns the schema into the
// list of PLAINTEXT paths ("actions[].id"), and every other text in the column is encrypted, at any
// depth, named in the schema or not. So text nobody listed is stored encrypted, never readable.
// Numbers, booleans and null stay as they are, and so do an object's keys.
//
// A row stands where a body does: its JSON columns are the top-level fields of one object schema
// (UNREADABLE_PRISMA_JSON_COLUMNS), so a path starts with the column's name.
import { type RequestFieldPath, coversPath, isPlainObject, parseRequestPath, requestPathsOf } from './request-paths.js';
import { UnreadableString } from './unreadable-string.js';

/** The JSON columns with encrypted text, and the plaintext paths inside them (each from its column's name). */
export type StoredJsonRule = { readonly columns: ReadonlySet<string>; readonly plaintext: readonly RequestFieldPath[] };

/** A rule from its two lists (storedJsonListsOf). Throws on a path that is not one, or is in no listed column. */
export function storedJsonRule(columns: readonly string[], plaintextFields: readonly string[]): StoredJsonRule {
  const listed = new Set(columns);
  const plaintext = plaintextFields.map((field) => {
    const path = parseRequestPath(field);
    if (!path || !listed.has(path[0]!)) throw new Error(`"${field}" is not a path into one of the JSON columns ${columns.join(', ')}`);
    return path;
  });
  return { columns: listed, plaintext };
}

/** The two lists a rule for `schema` (an object schema: one field per JSON column) holds, and what the list cannot name. */
export function storedJsonListsOf(schema: { shape: Record<string, unknown> }): { columns: string[]; plaintextFields: string[]; problems: string[] } {
  const { plaintext, problems } = requestPathsOf(schema);
  return { columns: Object.keys(schema.shape).sort(), plaintextFields: plaintext, problems };
}

/**
 * `column`'s `value` with `fn` applied to each text the rule does not list as plaintext: a string or
 * an `UnreadableString`, in document order. What changed is copied, the input is untouched, and an
 * unchanged value is returned as it is.
 */
export function mapUnreadableText(rule: StoredJsonRule, column: string, value: unknown, fn: (text: string | UnreadableString) => unknown): unknown {
  if (!rule.columns.has(column)) return value;
  return visit(value, [column], rule.plaintext, fn);
}

function visit(value: unknown, at: string[], plaintext: readonly RequestFieldPath[], fn: (text: string | UnreadableString) => unknown): unknown {
  if (plaintext.some((listed) => coversPath(listed, at))) return value;
  if (typeof value === 'string' || value instanceof UnreadableString) return fn(value);
  if (Array.isArray(value)) {
    let out: unknown[] | undefined;
    value.forEach((item, index) => {
      const mapped = visit(item, [...at, '[]'], plaintext, fn);
      if (mapped !== item) (out ??= [...value])[index] = mapped;
    });
    return out ?? value;
  }
  if (!isPlainObject(value)) return value;
  let out: Record<string, unknown> | undefined;
  for (const [key, item] of Object.entries(value)) {
    const mapped = visit(item, [...at, key], plaintext, fn);
    // Defined, not assigned: an own key named `__proto__` (JSON.parse makes one) must not reach the prototype setter.
    if (mapped !== item) Object.defineProperty((out ??= { ...value }), key, { value: mapped, enumerable: true, configurable: true, writable: true });
  }
  return out ?? value;
}

/** Whether what is at `path` in `column` (a Prisma Json filter's `path`: keys, and array indexes) is listed as plaintext, so it can be compared. */
export function isStoredPlaintext(rule: StoredJsonRule, column: string, path: readonly string[]): boolean {
  const at = [column, ...path.map((segment) => (/^-?\d+$/.test(segment) ? '[]' : segment))];
  return rule.plaintext.some((listed) => coversPath(listed, at));
}
