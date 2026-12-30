// UnreadableString: the box a sealed value travels in through the backend. It prints and serializes
// as "<redacted>", and only this file can read what it holds: reveal() is not exported. A value is
// opened only through one of the five doors below, each right before it leaves the backend's
// hands; scripts/validate-unreadable-boundaries.sh lists which files may use each door.
// unreadableString() marks a schema field as one.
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
 * other than through a door is a compile error, and turning it into text throws: a template or `+`
 * (toPrimitive), `String()` (toString) and `JSON.stringify` (toJSON, so `res.json`, axios bodies,
 * cache writes). The lint rule `no-unreadable-as-text` finds those at compile time. Only
 * inspecting it (console.log, util.inspect) and the logger (redactUnreadable) show it, as
 * `<redacted>`. Only the doors below open it.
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

/** The wrapped string. Not exported: outside this file a value is opened only through a door below. */
function reveal(wrapper: UnreadableString): string {
  if (!values.has(wrapper)) throw new TypeError('an UnreadableString door needs an UnreadableString');
  return values.get(wrapper) as string;
}

/**
 * The five doors: the only ways to read an UnreadableString, each right before the value leaves
 * the backend's hands. Which backend files may use each one is fixed in
 * scripts/validate-unreadable-boundaries.sh (owned in .github/CODEOWNERS).
 */

/** Door 1: the value a Zero mutator writes to an unreadable column (zero/unreadableTransaction.ts, tx.mutate). */
export function openForZeroWrite(value: UnreadableString): string {
  return reveal(value);
}

/** Door 2: the value a Prisma write stores in a sealed column (database/unreadableLayer.ts). */
export function openForPrismaWrite(value: UnreadableString): string {
  return reveal(value);
}

/**
 * Door 3: the value an answer or a socket event carries to the client, re-encrypted for it on the
 * way (framework/unreadableResponse.ts, services/websocketService.ts).
 */
export function openForClient(value: UnreadableString): string {
  return reveal(value);
}

/**
 * Door 4: the value sent to the encryption service for compose or facts, or to in-process
 * @xyne/transform while client encryption is off (services/encryption/sealedBuilder.ts, facts.ts).
 */
export function openForEncryptionService(value: UnreadableString): string {
  return reveal(value);
}

/**
 * Door 5: the value a request to another service carries, sealed by the egress gateway when it is
 * on (services/encryption/egress.ts), and a search document field (vespa/indexText.ts).
 */
export function openForEgress(value: UnreadableString): string {
  return reveal(value);
}

/** A door, for code shared by two of them (the backend's unwrapColumns serves both database writes). */
export type Door = (value: UnreadableString) => string;

/**
 * Whether an optional text field carries any characters, for a contract's "one of these is
 * required" checks: `!!value` would be true for every `UnreadableString`, even an empty one.
 * Reads only the length, never the content (a ciphertext of "" is not empty, as before).
 */
export function hasText(value: string | UnreadableString | null | undefined): boolean {
  if (value instanceof UnreadableString) return (values.get(value) ?? '').length > 0;
  return !!value;
}

/**
 * Whether an `unreadableJson()` value carries anything: not absent, not `""`, `[]` or `{}`. Reads
 * only that, never the content. Sealed (ciphertext), it counts as carrying something.
 */
export function hasJsonContent(value: UnreadableString | null | undefined): boolean {
  if (!(value instanceof UnreadableString)) return false;
  const stored = values.get(value) ?? '';
  return stored !== '' && stored !== '[]' && stored !== '{}';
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

const CIPHERTEXT = /^ENC:v\d+\|/;

/**
 * Marks a structured contract field (an array or object) as unreadable as a whole: the client
 * sends it as one encrypted JSON string, and the handler gets that JSON text as an
 * `UnreadableString`, to hand to compose and to read only through facts. Sent as the value
 * itself (no client encryption) or as JSON text (a form-encoded body), it is validated as
 * `schema` first. Chain `.optional()` / `.nullable()` after it.
 */
export function unreadableJson<T extends z.ZodType>(schema: T) {
  const marked = z.union([z.string(), schema]).transform((value, ctx) => {
    if (typeof value === 'string' && CIPHERTEXT.test(value)) return UnreadableString.make(value);
    let parsed: unknown = value;
    if (typeof value === 'string') {
      try {
        parsed = JSON.parse(value);
      } catch {
        ctx.addIssue({ code: 'custom', message: 'must be JSON' });
        return z.NEVER;
      }
    }
    const result = schema.safeParse(parsed);
    if (!result.success) {
      for (const issue of result.error.issues) ctx.addIssue({ code: 'custom', message: issue.message, path: issue.path });
      return z.NEVER;
    }
    return UnreadableString.make(JSON.stringify(result.data));
  });
  unreadableSchemas.add(marked);
  return marked;
}

const encryptedTextsSchemas = new WeakSet<object>();

/**
 * Marks a structured contract field whose texts are each encrypted on their own, whatever its keys
 * are: `encryptedTexts(z.record(z.string(), z.unknown()))`. The handler gets the object, with
 * ciphertext for each text; its keys, numbers and booleans are readable. Chain `.optional()` /
 * `.nullable()` after it.
 */
export function encryptedTexts<T extends z.ZodType>(schema: T): T {
  const marked = schema.clone();
  encryptedTextsSchemas.add(marked);
  return marked;
}

/** Whether a field schema is `encryptedTexts()`, looking through the same wrappers as isUnreadableSchema. */
export function isEncryptedTextsSchema(schema: unknown): boolean {
  let current = schema;
  while (current && typeof current === 'object') {
    if (encryptedTextsSchemas.has(current)) return true;
    current = (current as { def?: { innerType?: unknown } }).def?.innerType;
  }
  return false;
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
