import { z } from 'zod';
import { isCiphertextValue } from '../crypto/field-decrypt.js';
import { encodePlaintext, type KindValue, type UnreadableKind } from './unreadable-kind.js';

const REDACTED = '<redacted>';

/**
 * What an `Unreadable` holds: the value as stored (ciphertext, whatever the kind), or the
 * plaintext of its kind while it is not encrypted.
 */
export type HeldValue<K extends UnreadableKind = UnreadableKind> = string | KindValue[K];

/** The wrapped values, keyed by wrapper: nothing on the wrapper itself holds or shows them. */
const held = new WeakMap<object, { kind: UnreadableKind; value: unknown }>();

/**
 * A value code may carry but not read. Printing, concatenating, JSON-serializing or inspecting
 * it gives `<redacted>`, and it has none of the value's members, so reading it without
 * `reveal()` is a compile error. This guards against accidental exposure (logs, error payloads,
 * responses); it is not a boundary against code that calls `reveal()`.
 *
 * `K` is the kind of value it holds. Code that only carries the value writes `Unreadable` and
 * never needs to know it; the contracts and column lists that create one set it.
 */
export class Unreadable<K extends UnreadableKind = UnreadableKind> {
  /** Makes the type nominal per kind; never set. */
  declare private readonly unreadableKind: K;

  private constructor() {}

  static make<K extends UnreadableKind>(kind: K, value: HeldValue<K>): Unreadable<K> {
    const wrapper = new Unreadable<K>();
    held.set(wrapper, { kind, value });
    return wrapper;
  }

  toString(): string {
    return REDACTED;
  }

  toJSON(): string {
    return REDACTED;
  }

  [Symbol.toPrimitive](): string {
    return REDACTED;
  }
}

// What console.log and util.inspect print in Node; looked up by name so this file has no Node import.
Object.defineProperty(Unreadable.prototype, Symbol.for('nodejs.util.inspect.custom'), {
  value: () => `Unreadable(${REDACTED})`,
});

function heldBy(wrapper: Unreadable): { kind: UnreadableKind; value: unknown } {
  const entry = held.get(wrapper);
  if (!entry) throw new TypeError('reveal() needs an Unreadable');
  return entry;
}

/** The wrapped value. The one way to read an `Unreadable`; each call site is a place the value is exposed. */
export function reveal<K extends UnreadableKind>(wrapper: Unreadable<K>): HeldValue<K> {
  return heldBy(wrapper).value as HeldValue<K>;
}

/**
 * The wrapped value as text for the encryption service: ciphertext as it is, plaintext encoded
 * by its kind (`encodePlaintext`), so the service can carry it without knowing the kind.
 */
export function revealAsPlaintext(wrapper: Unreadable): string {
  const { kind, value } = heldBy(wrapper);
  if (isCiphertextValue(value)) return value;
  return encodePlaintext(kind, value as KindValue[typeof kind]);
}

/**
 * Whether an optional text field carries any characters, for a contract's "one of these is
 * required" checks: `!!value` would be true for every `Unreadable`, even an empty one.
 * Reads only the length, never the content (a ciphertext of "" is not empty, as before).
 */
export function hasText(value: string | Unreadable<'string'> | null | undefined): boolean {
  if (value instanceof Unreadable) return ((held.get(value)?.value as string | undefined) ?? '').length > 0;
  return !!value;
}

/** The kind each marked field schema holds, by schema object. */
const markedKinds = new WeakMap<object, UnreadableKind>();

function mark<S extends object>(schema: S, kind: UnreadableKind): S {
  markedKinds.set(schema, kind);
  return schema;
}

/** A ciphertext string, which a marked field also accepts in place of its value. */
const ciphertextSchema = z.string().refine(isCiphertextValue);

/**
 * Marks a contract field as unreadable, by the kind of value it holds:
 *
 *   content: unreadable.string(),
 *   sections: unreadable.json(sectionsSchema),
 *
 * The field is validated as its schema and handed to the handler as `Unreadable<kind>` (see
 * `makeUnreadable`). A JSON field also accepts ciphertext, the form it arrives in once the client
 * encrypts it. Chain `.optional()` / `.nullable()` after it.
 */
export const unreadable = {
  string(schema: z.ZodType<string, string> = z.string()) {
    return mark(schema.transform(value => Unreadable.make('string', value)), 'string');
  },
  json<S extends z.ZodType<KindValue['json']>>(schema: S) {
    const marked = z.union([ciphertextSchema, schema]).transform(value => Unreadable.make('json', value as HeldValue<'json'>));
    // Callers send the plain value; the ciphertext form is the client encryption's, not theirs.
    return mark(marked as unknown as z.ZodType<Unreadable<'json'>, z.input<S>>, 'json');
  },
};

/** The kind a field schema is marked with, looking through `.optional()`, `.nullable()` and `.default()`; undefined when unmarked. */
export function unreadableKindOf(schema: unknown): UnreadableKind | undefined {
  let current = schema;
  while (current && typeof current === 'object') {
    const kind = markedKinds.get(current);
    if (kind) return kind;
    current = (current as { def?: { innerType?: unknown } }).def?.innerType;
  }
  return undefined;
}

/** The kind of each marked field of an object schema's shape. */
export function unreadableFieldKinds(shape: Readonly<Record<string, unknown>>): Record<string, UnreadableKind> {
  const kinds: Record<string, UnreadableKind> = {};
  for (const [name, field] of Object.entries(shape)) {
    const kind = unreadableKindOf(field);
    if (kind) kinds[name] = kind;
  }
  return kinds;
}

type IsAny<T> = 0 extends 1 & T ? true : false;

/** The kind of `V` when it is an `Unreadable` (nulls aside), else never. */
export type KindOfUnreadable<V> = IsAny<V> extends true
  ? never
  : [NonNullable<V>] extends [never]
    ? never
    : [NonNullable<V>] extends [Unreadable<infer K>]
      ? K
      : never;
