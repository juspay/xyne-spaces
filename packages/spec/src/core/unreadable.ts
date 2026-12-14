// Unreadable<T>: the box a sealed value of type T travels in through the backend. It prints and
// serializes as "<redacted>", and only this file can read what it holds: reveal() is not exported.
// A value is opened only through one of the five doors below, each right before it leaves the
// backend's hands; scripts/validate-unreadable-boundaries.sh lists which files may use each door.
// unreadable.text() / unreadable.json() mark a schema field as one.
import { z } from 'zod';
import { isCiphertextValue } from './ciphertext.js';
import { encodePlaintext, type KindOf, type KindValue, type UnreadableKind, type UnreadableValue } from './unreadable-kind.js';

const REDACTED = '<redacted>';

/** What an `Unreadable<T>` holds: the value as stored (ciphertext, whatever `T`), or `T` while it is not encrypted. */
export type HeldValue<T extends UnreadableValue> = string | T;

/** The wrapped values, keyed by wrapper: nothing on the wrapper itself holds or shows them. */
const held = new WeakMap<object, { kind: UnreadableKind; value: unknown }>();

/** Thrown when an Unreadable is used as text: it would otherwise go out as something else, silently. */
export class UnreadableMisuse extends TypeError {
  constructor(how: string) {
    super(
      `Unreadable used as text (${how}). Decide on facts, build new text with compose, ` +
        `or write it through the database layer as it is; to log it, pass it to the logger, which redacts it.`,
    );
    this.name = 'UnreadableMisuse';
  }
}

/**
 * Any `Unreadable`, whatever it holds: for code that only carries or detects one (redaction, the
 * write and response boundaries).
 *
 * It has none of the value's members, so reading it other than through a door is a compile error,
 * and turning it into text throws: a template or `+` (toPrimitive), `String()` (toString) and
 * `JSON.stringify` (toJSON, so `res.json`, axios bodies, cache writes). The lint rule
 * `no-unreadable-as-text` finds those at compile time. Only inspecting it (console.log,
 * util.inspect) and the logger (redactUnreadable) show it, as `<redacted>`.
 */
export abstract class AnyUnreadable {
  /** Makes the type nominal; never set. */
  declare private readonly anyUnreadable: true;

  protected constructor() {}

  /** `this: never` makes an explicit `box.toString()` a compile error too. */
  toString(this: never): string {
    throw new UnreadableMisuse('String() / toString');
  }

  toJSON(): string {
    throw new UnreadableMisuse('JSON.stringify');
  }

  [Symbol.toPrimitive](): string {
    throw new UnreadableMisuse('template literal / + / comparison');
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

/**
 * `value` with every Unreadable in it (at any depth) replaced by `<redacted>`, for a logger
 * or error report to serialize. Copies only what it changes; keeps symbol keys (winston's).
 */
export function redactUnreadable<T>(value: T, seen: WeakSet<object> = new WeakSet()): T {
  if (value instanceof AnyUnreadable) return REDACTED as T;
  if (!value || typeof value !== 'object' || seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) {
    let out: unknown[] | undefined;
    value.forEach((item, index) => {
      const redacted = redactUnreadable(item, seen);
      if (redacted !== item) (out ??= [...value])[index] = redacted;
    });
    return (out ?? value) as T;
  }
  // Plain objects only: class instances (Date, Error, Buffer, ...) are left to the serializer.
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  let out: Record<string | symbol, unknown> | undefined;
  for (const key of Reflect.ownKeys(value)) {
    const item = (value as Record<string | symbol, unknown>)[key];
    const redacted = redactUnreadable(item, seen);
    if (redacted !== item) {
      // Descriptors, not assignment: an own key named `__proto__` (JSON.parse makes one) must not reach the prototype setter.
      out ??= Object.create(proto, Object.getOwnPropertyDescriptors(value)) as Record<string | symbol, unknown>;
      Object.defineProperty(out, key, { value: redacted, enumerable: true, writable: true, configurable: true });
    }
  }
  return (out ?? value) as T;
}

/** The wrapped value and its kind. Not exported: outside this file a value is opened only through a door below. */
function heldBy(wrapper: AnyUnreadable): { kind: UnreadableKind; value: unknown } {
  const entry = held.get(wrapper);
  if (!entry) throw new TypeError('an Unreadable door needs an Unreadable');
  return entry;
}

function reveal(wrapper: AnyUnreadable): unknown {
  return heldBy(wrapper).value;
}

/**
 * The five doors: the only ways to read an Unreadable, each right before the value leaves the
 * backend's hands. Which backend files may use each one is fixed in
 * scripts/validate-unreadable-boundaries.sh (owned in .github/CODEOWNERS). Doors 1, 2, 3 and 5 give
 * the value as it is held (`HeldValue<T>`), or as `unknown` to code holding an `AnyUnreadable`.
 */

/** Door 1: the value a Zero mutator writes to an unreadable column (zero/unreadableTransaction.ts, tx.mutate). */
export function openForZeroWrite<T extends UnreadableValue>(value: Unreadable<T>): HeldValue<T>;
export function openForZeroWrite(value: AnyUnreadable): unknown;
export function openForZeroWrite(value: AnyUnreadable): unknown {
  return reveal(value);
}

/** Door 2: the value a Prisma write stores in a sealed column (database/unreadableLayer.ts). */
export function openForPrismaWrite<T extends UnreadableValue>(value: Unreadable<T>): HeldValue<T>;
export function openForPrismaWrite(value: AnyUnreadable): unknown;
export function openForPrismaWrite(value: AnyUnreadable): unknown {
  return reveal(value);
}

/**
 * Door 3: the value an answer or a socket event carries to the client, re-encrypted for it on the
 * way (framework/unreadableResponse.ts, services/websocketService.ts).
 */
export function openForClient<T extends UnreadableValue>(value: Unreadable<T>): HeldValue<T>;
export function openForClient(value: AnyUnreadable): unknown;
export function openForClient(value: AnyUnreadable): unknown {
  return reveal(value);
}

/**
 * Door 4: the value sent to the encryption service for compose or facts, or to in-process
 * @xyne/transform while client encryption is off (services/encryption/sealedBuilder.ts, facts.ts).
 * As text: ciphertext as it is, plaintext encoded by its kind (`encodePlaintext`), so the service
 * can carry it without knowing the kind.
 */
export function openForEncryptionService(value: AnyUnreadable): string {
  const { kind, value: inner } = heldBy(value);
  if (isCiphertextValue(inner)) return inner;
  return encodePlaintext(kind, inner as KindValue[typeof kind]);
}

/**
 * Door 5: the value a request to another service carries, sealed by the egress gateway when it is
 * on (services/encryption/egress.ts), and a search document field (vespa/indexText.ts).
 */
export function openForEgress<T extends UnreadableValue>(value: Unreadable<T>): HeldValue<T>;
export function openForEgress(value: AnyUnreadable): unknown;
export function openForEgress(value: AnyUnreadable): unknown {
  return reveal(value);
}

/** A door that gives the value as it is held, for code shared by two of them (the backend's unwrapColumns serves both database writes). */
export type Door = typeof openForZeroWrite;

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

/** A ciphertext string, which a marked JSON field also accepts in place of its value. */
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
    return mark(schema.transform((value) => Unreadable.text(value)), 'string');
  },
  /** `schema` gives the field's exact type; it cannot be a bare string (that is `text()`). */
  json<S extends z.ZodType<Exclude<UnreadableValue, string>>>(schema: S) {
    const marked = z.union([ciphertextSchema, schema]).transform((value) => Unreadable.ofKind('json', value));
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

/**
 * Whether `schema` is marked unreadable or holds a marked schema anywhere inside: in an array's
 * elements or an object's fields (through optional / nullable / default wrappers). A compose
 * template's input like `attachments: z.array(z.object({ name: unreadable.text() }))` holds
 * unreadable values.
 */
export function holdsUnreadableSchema(schema: unknown, seen: Set<unknown> = new Set()): boolean {
  let current = schema;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    if (markedKinds.has(current)) return true;
    const def = (current as { def?: { innerType?: unknown; element?: unknown; shape?: Record<string, unknown>; options?: unknown[] } }).def;
    if (def?.element !== undefined) return holdsUnreadableSchema(def.element, seen);
    if (Array.isArray(def?.options)) return def.options.some((option) => holdsUnreadableSchema(option, seen));
    if (def?.shape) return Object.values(def.shape).some((field) => holdsUnreadableSchema(field, seen));
    current = def?.innerType;
  }
  return false;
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
