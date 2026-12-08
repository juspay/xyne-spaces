// UnreadableString: the box a sealed value travels in through the backend. It prints and serializes
// as "<redacted>" and only reveal() opens it; reveal() is allowed in a few backend files
// (scripts/validate-unreadable-boundaries.sh, backend ESLint). unreadableString() marks a schema field
// as one.
import { z } from 'zod';

const REDACTED = '<redacted>';

/** The wrapped strings, keyed by wrapper: nothing on the wrapper itself holds or shows them. */
const values = new WeakMap<object, string>();

/** Thrown when an UnreadableString is used as text: it would otherwise go out as something else, silently. */
export class UnreadableStringMisuse extends TypeError {
  constructor(how: string) {
    super(
      `UnreadableString used as text (${how}). Decide on facts, build new text with compose, ` +
        `or write it through the database layer as it is; to log it, pass it to the logger, which redacts it.`,
    );
    this.name = 'UnreadableStringMisuse';
  }
}

/**
 * A string code may carry but not read. It has none of a string's members, so reading it
 * without `reveal()` is a compile error, and turning it into text throws: a template or `+`
 * (toPrimitive), `String()` (toString) and `JSON.stringify` (toJSON, so `res.json`, axios bodies,
 * cache writes). The lint rule `no-unreadable-as-text` finds those at compile time. Only
 * inspecting it (console.log, util.inspect) and the logger (redactUnreadable) show it, as
 * `<redacted>`. This guards against accidental exposure; it is not a boundary against code that
 * calls `reveal()`.
 */
export class UnreadableString {
  /** Makes the type nominal; never set. */
  declare private readonly unreadable: true;

  private constructor() {}

  static make(value: string): UnreadableString {
    const wrapper = new UnreadableString();
    values.set(wrapper, value);
    return wrapper;
  }

  /** `this: never` makes an explicit `box.toString()` a compile error too. */
  toString(this: never): string {
    throw new UnreadableStringMisuse('String() / toString');
  }

  toJSON(): string {
    throw new UnreadableStringMisuse('JSON.stringify');
  }

  [Symbol.toPrimitive](): string {
    throw new UnreadableStringMisuse('template literal / + / comparison');
  }
}

// What console.log and util.inspect print in Node; looked up by name so this file has no Node import.
Object.defineProperty(UnreadableString.prototype, Symbol.for('nodejs.util.inspect.custom'), {
  value: () => `UnreadableString(${REDACTED})`,
});

/**
 * `value` with every UnreadableString in it (at any depth) replaced by `<redacted>`, for a logger
 * or error report to serialize. Copies only what it changes; keeps symbol keys (winston's).
 */
export function redactUnreadable<T>(value: T, seen: WeakSet<object> = new WeakSet()): T {
  if (value instanceof UnreadableString) return REDACTED as T;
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

/** The wrapped string. The one way to read an `UnreadableString`; each call site is a place the value is exposed. */
export function reveal(wrapper: UnreadableString): string {
  if (!values.has(wrapper)) throw new TypeError('reveal() needs an UnreadableString');
  return values.get(wrapper) as string;
}

/**
 * Whether an optional text field carries any characters, for a contract's "one of these is
 * required" checks: `!!value` would be true for every `UnreadableString`, even an empty one.
 * Reads only the length, never the content (a ciphertext of "" is not empty, as before).
 */
export function hasText(value: string | UnreadableString | null | undefined): boolean {
  if (value instanceof UnreadableString) return (values.get(value) ?? '').length > 0;
  return !!value;
}

const unreadableSchemas = new WeakSet<object>();

/**
 * Marks a contract field as unreadable: `content: unreadableString()`. The field is validated
 * as `schema` (any string by default) and handed to the handler as `UnreadableString` (see
 * `makeUnreadable`). Chain `.optional()` / `.nullable()` after it.
 */
export function unreadableString(schema: z.ZodType<string, string> = z.string()) {
  const marked = schema.transform((value) => UnreadableString.make(value));
  unreadableSchemas.add(marked);
  return marked;
}

/** Whether a field schema is `unreadableString()`, looking through `.optional()`, `.nullable()` and `.default()`. */
export function isUnreadableSchema(schema: unknown): boolean {
  let current = schema;
  while (current && typeof current === 'object') {
    if (unreadableSchemas.has(current)) return true;
    current = (current as { def?: { innerType?: unknown } }).def?.innerType;
  }
  return false;
}

/**
 * Whether `schema` is `unreadableString()` or holds one anywhere inside: in an array's elements or
 * an object's fields (through optional / nullable / default wrappers). A compose template's input
 * like `attachments: z.array(z.object({ name: unreadableString() }))` holds unreadable values.
 */
export function holdsUnreadableSchema(schema: unknown, seen: Set<unknown> = new Set()): boolean {
  let current = schema;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    if (unreadableSchemas.has(current)) return true;
    const def = (current as { def?: { innerType?: unknown; element?: unknown; shape?: Record<string, unknown>; options?: unknown[] } }).def;
    if (def?.element !== undefined) return holdsUnreadableSchema(def.element, seen);
    if (Array.isArray(def?.options)) return def.options.some((option) => holdsUnreadableSchema(option, seen));
    if (def?.shape) return Object.values(def.shape).some((field) => holdsUnreadableSchema(field, seen));
    current = def?.innerType;
  }
  return false;
}
