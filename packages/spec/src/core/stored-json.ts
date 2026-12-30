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
import { type RequestFieldPath, isPlainObject, mapAtPath, parseRequestPath, requestPathsOf } from './request-paths.js';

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

/**
 * A rule by key name, for JSON with no fixed shape (a workflow run's data: any step's input and
 * output, a trigger's payload). A text stays plaintext when the key it is under is listed, at any
 * depth; an array's items are under the array's key. Every other text is encrypted, and so is all
 * text below a `sealedUnder` key (a payload from outside, whose keys mean nothing here). Keys are
 * never encrypted one by one, so below a `sealedUnder` key an object with a key that is not a name
 * (`isNameKey`: an email, a sentence, an id used as a key) is encrypted whole, as one text.
 */
export type StoredJsonKeyRule = {
  readonly plainKeys: ReadonlySet<string>;
  /** A key ending in one of these is plaintext too ("Id": ticketId, boardId). */
  readonly plainKeyEndings: readonly string[];
  readonly sealedUnder: ReadonlySet<string>;
  /**
   * Keys that are plaintext in one place only: by the keys an object sits under, nearest last and
   * joined with dots (an array's items are under the array's key). `form.fields` → `name` keeps a
   * form field's name and nothing else called `name`. `sealedUnder` still wins.
   */
  readonly plainKeysUnder?: ReadonlyMap<string, ReadonlySet<string>>;
};

/**
 * Whether `key` is a name a program gave (`status`, `ticket_id`, `content-type`): a letter, `_` or
 * `$`, then letters, digits, `_`, `$` or `-`, at most 64 in all. Anything else may be what someone
 * wrote, or an id, used as a key. The encryption service and the transit gateway keep the same rule:
 * change it there too.
 */
export function isNameKey(key: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$-]{0,63}$/.test(key);
}

/** Whether `key`, in an object at `path`, is plaintext by the rule's `plainKeysUnder`. */
function isPlainKeyAt(rule: StoredJsonKeyRule, path: string, key: string): boolean {
  if (!rule.plainKeysUnder || !path) return false;
  for (const [under, keys] of rule.plainKeysUnder) {
    if (keys.has(key) && (path === under || path.endsWith(`.${under}`))) return true;
  }
  return false;
}

/** Whether text under `key` stays plaintext by `rule`. */
function isPlainKey(rule: StoredJsonKeyRule, key: string): boolean {
  return rule.plainKeys.has(key) || rule.plainKeyEndings.some((ending) => key.length > ending.length && key.endsWith(ending));
}

/**
 * `value` (parsed JSON) with `fn` applied to each text `rule` does not leave plaintext, in document
 * order. What changed is copied, the input is untouched, and an unchanged value is returned as it is.
 * An object below a `sealedUnder` key with a key that is not a name is given to `fn` whole, as
 * `wholeText` writes it (JSON by default), with no key.
 */
export function mapUnreadableTextByKey(
  rule: StoredJsonKeyRule,
  value: unknown,
  fn: (text: string, key: string | undefined) => unknown,
  wholeText: (object: Record<string, unknown>) => string = (object) => JSON.stringify(object),
): unknown {
  return visitByKey(value, undefined, '', false, rule, fn, wholeText);
}

/** `path`: the keys the value sits under, joined with dots (an array adds nothing). */
function visitByKey(
  value: unknown,
  key: string | undefined,
  path: string,
  sealed: boolean,
  rule: StoredJsonKeyRule,
  fn: (text: string, key: string | undefined) => unknown,
  wholeText: (object: Record<string, unknown>) => string,
): unknown {
  if (typeof value === 'string') return !sealed && key !== undefined && isPlainKey(rule, key) ? value : fn(value, sealed ? undefined : key);
  if (Array.isArray(value)) {
    let out: unknown[] | undefined;
    value.forEach((item, index) => {
      const mapped = visitByKey(item, key, path, sealed, rule, fn, wholeText);
      if (mapped !== item) (out ??= [...value])[index] = mapped;
    });
    return out ?? value;
  }
  if (!isPlainObject(value)) return value;
  // Keys are not encrypted one by one: an outside object keyed by what someone wrote is one text.
  if (sealed && Object.keys(value).some((name) => !isNameKey(name))) return fn(wholeText(value), undefined);
  let out: Record<string, unknown> | undefined;
  for (const [name, item] of Object.entries(value)) {
    // A text this object's place makes plaintext is left as it is; an object or array under the key is not.
    if (typeof item === 'string' && !sealed && isPlainKeyAt(rule, path, name)) continue;
    const mapped = visitByKey(item, name, path ? `${path}.${name}` : name, sealed || rule.sealedUnder.has(name), rule, fn, wholeText);
    if (mapped !== item) Object.defineProperty((out ??= { ...value }), name, { value: mapped, enumerable: true, configurable: true, writable: true });
  }
  return out ?? value;
}
