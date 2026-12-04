import { z } from 'zod';
import { isCiphertextValue } from '../crypto/field-decrypt.js';
import { encodePlaintext, type KindOf, type KindValue, type UnreadableKind, type UnreadableValue } from './unreadable-kind.js';

const REDACTED = '<redacted>';

/** What an `Unreadable<T>` holds: the value as stored (ciphertext, whatever `T`), or `T` while it is not encrypted. */
export type HeldValue<T extends UnreadableValue> = string | T;

/** The wrapped values, keyed by wrapper: nothing on the wrapper itself holds or shows them. */
const held = new WeakMap<object, { kind: UnreadableKind; value: unknown }>();

/**
 * Any `Unreadable`, whatever it holds: for code that only carries or detects one (redaction, the
 * write and response boundaries). `reveal()` does not take it; `revealAsPlaintext()` does.
 *
 * Printing, concatenating, JSON-serializing or inspecting one gives `<redacted>`, and it has none
 * of the value's members, so reading it without `reveal()` is a compile error. This guards
 * against accidental exposure (logs, error payloads, responses); it is not a boundary against
 * code that calls `reveal()`.
 */
export abstract class AnyUnreadable {
  /** Makes the type nominal; never set. */
  declare private readonly anyUnreadable: true;

  protected constructor() {}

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

/**
 * A value code may carry but not read, of type `T`: `Unreadable<string>` for text,
 * `Unreadable<{ amount: number }>` for JSON of that shape. `T` is required and exact: an
 * `Unreadable` of one type is not one of another, wider or narrower. Code that holds any of them
 * writes `AnyUnreadable`.
 */
export class Unreadable<in out T extends UnreadableValue> extends AnyUnreadable {
  /** Makes the type nominal per `T`; never set. */
  declare private readonly unreadableValue: T;

  private constructor() {
    super();
  }

  /** Text: the stored ciphertext, or the plaintext while it is not encrypted. */
  static text(value: string): Unreadable<string> {
    return Unreadable.ofKind('string', value) as Unreadable<string>;
  }

  /**
   * JSON of type `T`: the stored ciphertext, or the value while it is not encrypted. `T` is
   * written at the call (`Unreadable.json<Sections>(value)`); without it the call does not compile.
   */
  static json<T extends Exclude<UnreadableValue, string> = never>(value: [T] extends [never] ? never : HeldValue<NoInfer<T>>): Unreadable<T> {
    return Unreadable.ofKind('json', value) as Unreadable<T>;
  }

  /**
   * An `Unreadable` of a kind known only at runtime (a contract's or column list's kinds): the
   * caller's types say what it holds.
   */
  static ofKind(kind: UnreadableKind, value: unknown): AnyUnreadable {
    const wrapper = new Unreadable<never>();
    held.set(wrapper, { kind, value });
    return wrapper;
  }
}

// What console.log and util.inspect print in Node; looked up by name so this file has no Node import.
Object.defineProperty(AnyUnreadable.prototype, Symbol.for('nodejs.util.inspect.custom'), {
  value: () => `Unreadable(${REDACTED})`,
});

function heldBy(wrapper: AnyUnreadable): { kind: UnreadableKind; value: unknown } {
  const entry = held.get(wrapper);
  if (!entry) throw new TypeError('reveal() needs an Unreadable');
  return entry;
}

/** The wrapped value. The one way to read an `Unreadable`; each call site is a place the value is exposed. */
export function reveal<T extends UnreadableValue>(wrapper: Unreadable<T>): HeldValue<T> {
  return heldBy(wrapper).value as HeldValue<T>;
}

/**
 * The wrapped value as text for the encryption service: ciphertext as it is, plaintext encoded
 * by its kind (`encodePlaintext`), so the service can carry it without knowing the kind.
 */
export function revealAsPlaintext(wrapper: AnyUnreadable): string {
  const { kind, value } = heldBy(wrapper);
  if (isCiphertextValue(value)) return value;
  return encodePlaintext(kind, value as KindValue[typeof kind]);
}

/**
 * Whether an optional text field carries any characters, for a contract's "one of these is
 * required" checks: `!!value` would be true for every `Unreadable`, even an empty one.
 * Reads only the length, never the content (a ciphertext of "" is not empty, as before).
 */
export function hasText(value: string | Unreadable<string> | null | undefined): boolean {
  if (value instanceof AnyUnreadable) return ((held.get(value)?.value as string | undefined) ?? '').length > 0;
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
 * Marks a contract field as unreadable, by the type of value it holds:
 *
 *   content: unreadable.text(),
 *   sections: unreadable.json(sectionsSchema),
 *
 * The field is validated as its schema and handed to the handler as `Unreadable<string>`, or as
 * `Unreadable<the schema's output>` for JSON (see `makeUnreadable`). A JSON field also accepts
 * ciphertext, the form it arrives in once the client encrypts it. Chain `.optional()` /
 * `.nullable()` after it.
 */
export const unreadable = {
  text(schema: z.ZodType<string, string> = z.string()) {
    return mark(schema.transform(value => Unreadable.text(value)), 'string');
  },
  /** `schema` gives the field's exact type; it cannot be a bare string (that is `text()`). */
  json<S extends z.ZodType<Exclude<UnreadableValue, string>>>(schema: S) {
    const marked = z.union([ciphertextSchema, schema]).transform(value => Unreadable.ofKind('json', value));
    // Callers send the plain value; the ciphertext form is the client encryption's, not theirs.
    return mark(marked as unknown as z.ZodType<Unreadable<z.output<S>>, z.input<S>>, 'json');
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

/** The type `V` holds when it is an `Unreadable` (nulls aside), else never. */
export type ValueOfUnreadable<V> = IsAny<V> extends true
  ? never
  : [NonNullable<V>] extends [never]
    ? never
    : [NonNullable<V>] extends [Unreadable<infer T extends UnreadableValue>]
      ? T
      : never;

/** The kind of `V` when it is an `Unreadable` (nulls aside), else never. */
export type KindOfUnreadable<V> = [ValueOfUnreadable<V>] extends [never] ? never : KindOf<ValueOfUnreadable<V>>;
