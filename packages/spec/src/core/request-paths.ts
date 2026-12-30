// Paths into a request body (an API's body, a Zero mutator's args), as a REQUEST or MUTATOR rule's
// plaintext list names them: names joined with ".", "[]" after a name for every array level
// ("title", "a.b.d", "items[].id"). No "*": a path names its fields. A listed path covers every
// leaf under it.
//
// The plaintext list of a contract has one exact form (requestPathsOf):
//   - a field with no unreadableString() anywhere under it is listed whole ("f" covers f.g, f.h);
//   - a field with one is not listed; its children are, by the same rule, down to the
//     unreadableString() leaves, which are never listed. A field that is encryptedTexts() is a
//     leaf too: every text under it is encrypted.
// So `{ a: { b: { c: unreadableString(), d, e } }, f: { g, h } }` is ["a.b.d", "a.b.e", "f"]. The
// body's own top-level fields are always listed one by one (a body has no name to list).
//
// A union whose options are all objects (a discriminated union of shapes) is walked option by
// option at the same path, so its fields are named as an object's are; a field unreadable in one
// option and plaintext in another is a problem. An unreadableString() inside a record, any other
// union, lazy or other type the list cannot name without "*" is a contract problem
// (requestPathsOf's `problems`), as is a field the list must name whose key is not a name
// (letters, digits, _), such as "a.b" or "x-y". Keys under a field listed whole are never named.
import { isEncryptedTextsSchema, isUnreadableSchema } from './unreadable-string.js';

/** A path as segments: names, and `[]` for every element of an array. */
export type RequestFieldPath = readonly string[];

const ARRAY = '[]';
const NAME = /^[A-Za-z_]\w*$/;

/** `a.b.d` → ['a', 'b', 'd'], `items[].id` → ['items', '[]', 'id']; undefined for anything else (`*` included). */
export function parseRequestPath(path: string): RequestFieldPath | undefined {
  const out: string[] = [];
  for (const part of path.split('.')) {
    const name = part.replace(/(\[\])+$/, '');
    if (!NAME.test(name)) return undefined;
    out.push(name);
    for (let at = name.length; at < part.length; at += ARRAY.length) out.push(ARRAY);
  }
  return out;
}

/** The inverse of parseRequestPath. */
export function formatRequestPath(path: RequestFieldPath): string {
  return path.reduce((text, segment) => (segment === ARRAY ? `${text}${ARRAY}` : text === '' ? segment : `${text}.${segment}`), '');
}

/** Whether `listed` is `at` or a path above it. */
export function coversPath(listed: RequestFieldPath, at: RequestFieldPath): boolean {
  return listed.length <= at.length && listed.every((segment, index) => segment === at[index]);
}

// ─── The contract side ────────────────────────────────────────────────────────

type Def = {
  type?: string;
  innerType?: unknown;
  shape?: Record<string, unknown>;
  element?: unknown;
  getter?: () => unknown;
  options?: readonly unknown[];
  keyType?: unknown;
  valueType?: unknown;
  left?: unknown;
  right?: unknown;
  in?: unknown;
  out?: unknown;
  items?: readonly unknown[];
  rest?: unknown;
};

const defOf = (schema: unknown): Def | undefined => (schema as { def?: Def } | undefined)?.def;

/** The wrappers a field is looked through: they change whether it may be absent, not its shape. */
const WRAPPERS = new Set(['optional', 'nullable', 'default', 'prefault', 'readonly', 'nonoptional', 'catch']);

function unwrap(schema: unknown): unknown {
  let current = schema;
  while (!isUnreadableSchema(current) && !isEncryptedTextsSchema(current) && WRAPPERS.has(defOf(current)?.type ?? '')) current = defOf(current)!.innerType;
  return current;
}

/** Whether `schema` is unreadableString() or encryptedTexts(), or holds one anywhere inside, whatever the type. */
function holdsUnreadable(schema: unknown, seen: Set<unknown> = new Set()): boolean {
  if (!schema || typeof schema !== 'object' || seen.has(schema)) return false;
  seen.add(schema);
  if (isUnreadableSchema(schema) || isEncryptedTextsSchema(schema)) return true;
  const def = defOf(schema);
  if (!def) return false;
  const children = [
    def.innerType,
    def.element,
    def.keyType,
    def.valueType,
    def.left,
    def.right,
    def.in,
    def.out,
    def.rest,
    ...Object.values(def.shape ?? {}),
    ...(def.options ?? []),
    ...(def.items ?? []),
    ...(def.type === 'lazy' && def.getter ? [def.getter()] : []),
  ];
  return children.some((child) => holdsUnreadable(child, seen));
}

/** A request schema's unreadable paths, its plaintext list in its exact form, and what cannot be named. */
export type RequestPaths = {
  /** The unreadableString() fields, at any depth: `content`, `a.b.c`, `items[].text`. */
  unreadable: string[];
  /** The encryptedTexts() fields: every text under them is encrypted on its own. */
  encryptedTexts: string[];
  /** The plaintext list a manifest rule for this schema holds, sorted. */
  plaintext: string[];
  /** unreadableString() fields the list cannot name (inside a record, union, lazy, ...). */
  problems: string[];
};

function walk(schema: unknown, path: string[], out: RequestPaths): void {
  const key = path[path.length - 1]!;
  if (key !== ARRAY && !NAME.test(key)) {
    const parent = formatRequestPath(path.slice(0, -1));
    out.problems.push(`${parent === '' ? '' : `${parent}: `}field "${key}" cannot be named in a manifest rule; use letters, digits and _`);
    return;
  }
  if (isUnreadableSchema(schema)) {
    out.unreadable.push(formatRequestPath(path));
    return;
  }
  if (isEncryptedTextsSchema(schema)) {
    out.encryptedTexts.push(formatRequestPath(path));
    return;
  }
  const node = unwrap(schema);
  if (!holdsUnreadable(node)) {
    out.plaintext.push(formatRequestPath(path));
    return;
  }
  const def = defOf(node);
  if (def?.type === 'object') {
    for (const [key, field] of Object.entries(def.shape ?? {})) walk(field, [...path, key], out);
    return;
  }
  if (def?.type === 'array') {
    walk(def.element, [...path, ARRAY], out);
    return;
  }
  const options = (def?.type === 'union' ? def.options : undefined)?.map(unwrap);
  if (options && options.length > 0 && options.every((option) => defOf(option)?.type === 'object')) {
    walkObjectOptions(options, path, out);
    return;
  }
  out.problems.push(`${formatRequestPath(path)}: unreadableString() inside a ${def?.type ?? 'value'}, which a manifest rule cannot name; use objects and arrays`);
}

/** The options of a union of objects, each walked as an object at `path`, merged into `out`. */
function walkObjectOptions(options: readonly unknown[], path: string[], out: RequestPaths): void {
  const merged: RequestPaths = { unreadable: [], encryptedTexts: [], plaintext: [], problems: [] };
  for (const option of options) {
    for (const [key, field] of Object.entries(defOf(option)?.shape ?? {})) walk(field, [...path, key], merged);
  }
  const unreadable = [...new Set(merged.unreadable)];
  const encryptedTexts = [...new Set(merged.encryptedTexts)];
  const plaintext = [...new Set(merged.plaintext)];
  for (const field of [...unreadable, ...encryptedTexts]) {
    const at = parseRequestPath(field) ?? [];
    const clash = plaintext.find((listed) => coversPath(parseRequestPath(listed) ?? [], at));
    if (clash) out.problems.push(`${field}: encrypted in one option of a union, plaintext (${clash}) in another`);
  }
  out.unreadable.push(...unreadable);
  out.encryptedTexts.push(...encryptedTexts);
  out.plaintext.push(...plaintext);
  out.problems.push(...merged.problems);
}

/**
 * The key a fact of one array element is filed under: `path` (`values[].textValue`) with each
 * `[]` given its index in turn (`values[2].textValue`). A top-level field is its own key.
 */
export function indexedPath(path: string, indices: readonly number[]): string {
  let at = 0;
  return path.replace(/\[\]/g, () => `[${indices[at++] ?? 0}]`);
}

const cache = new WeakMap<object, RequestPaths>();

/** See the top of this file. `schema` is the body's (or the args') object schema. */
export function requestPathsOf(schema: unknown): RequestPaths {
  const key = schema as object;
  const cached = key && typeof key === 'object' ? cache.get(key) : undefined;
  if (cached) return cached;
  const out: RequestPaths = { unreadable: [], encryptedTexts: [], plaintext: [], problems: [] };
  const root = unwrap(schema);
  const def = defOf(root);
  if (def?.type === 'object') {
    // The body itself has no name to list: its fields are listed one by one.
    for (const [field, fieldSchema] of Object.entries(def.shape ?? {})) walk(fieldSchema, [field], out);
  } else if (holdsUnreadable(root)) {
    out.problems.push(`unreadableString() inside a ${def?.type ?? 'value'} body, which a manifest rule cannot name; use an object body`);
  }
  out.plaintext.sort();
  if (key && typeof key === 'object') cache.set(key, out);
  return out;
}

// ─── The value side ───────────────────────────────────────────────────────────

export const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/**
 * Calls `visit` for every leaf under `value` (anything that is not a plain object or an array)
 * with its path, array elements as `[]`. `value` itself is never a leaf: it is the body.
 */
export function forEachLeaf(value: unknown, visit: (path: RequestFieldPath, leaf: unknown) => void, path: string[] = []): void {
  if (Array.isArray(value)) {
    for (const item of value) visitChild(item, [...path, ARRAY], visit);
  } else if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value)) visitChild(item, [...path, key], visit);
  }
}

function visitChild(value: unknown, path: string[], visit: (path: RequestFieldPath, leaf: unknown) => void): void {
  if (Array.isArray(value) || isPlainObject(value)) forEachLeaf(value, visit, path);
  else visit(path, value);
}

/** `value` with `fn` applied to what sits at `path` (every element at `[]`); containers copied, the input untouched. */
export async function mapAtPathAsync(value: unknown, path: RequestFieldPath, fn: (leaf: unknown) => unknown | Promise<unknown>, at = 0): Promise<unknown> {
  if (at === path.length) return fn(value);
  const segment = path[at]!;
  if (segment === ARRAY) {
    return Array.isArray(value) ? Promise.all(value.map((item) => mapAtPathAsync(item, path, fn, at + 1))) : value;
  }
  if (!isPlainObject(value) || !(segment in value)) return value;
  return { ...value, [segment]: await mapAtPathAsync(value[segment], path, fn, at + 1) };
}

/** mapAtPathAsync for a synchronous `fn`. */
export function mapAtPath(value: unknown, path: RequestFieldPath, fn: (leaf: unknown) => unknown, at = 0): unknown {
  if (at === path.length) return fn(value);
  const segment = path[at]!;
  if (segment === ARRAY) return Array.isArray(value) ? value.map((item) => mapAtPath(item, path, fn, at + 1)) : value;
  if (!isPlainObject(value) || !(segment in value)) return value;
  return { ...value, [segment]: mapAtPath(value[segment], path, fn, at + 1) };
}

/**
 * `target` with what sits at `path` taken from `source` (element by element at `[]`), where
 * `source` has it; containers copied. For a parsed body whose unreadable fields must keep the
 * value as sent.
 */
export function copyAtPath(target: unknown, source: unknown, path: RequestFieldPath, at = 0): unknown {
  if (at === path.length) return source;
  const segment = path[at]!;
  if (segment === ARRAY) {
    if (!Array.isArray(target) || !Array.isArray(source)) return target;
    return target.map((item, index) => (index < source.length ? copyAtPath(item, source[index], path, at + 1) : item));
  }
  if (!isPlainObject(target) || !isPlainObject(source) || !(segment in source)) return target;
  return { ...target, [segment]: copyAtPath(target[segment], source[segment], path, at + 1) };
}
