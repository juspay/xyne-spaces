/**
 * The kinds of value an encrypted field can hold, and how each becomes the plaintext that is
 * encrypted. A field's kind comes from where it is declared (a contract's `unreadable.<kind>()`,
 * a column's type), never from the value. The kind travels inside the plaintext: a string is
 * stored as it is, every other kind behind a `\0<kind>:` tag, so whoever decrypts a value can
 * rebuild it without knowing where it came from. Postgres text cannot hold NUL, so no string
 * plaintext starts with the tag.
 */

export type JsonPrimitive = string | number | boolean | null;
export type JsonArray = JsonValue[];
export type JsonObject = { [key: string]: JsonValue };
export type JsonValue = JsonPrimitive | JsonArray | JsonObject;

/** The value each kind holds. A new kind is a new key here and a codec in `CODECS`. */
export interface KindValue {
  string: string;
  json: JsonValue;
}

export type UnreadableKind = keyof KindValue;

/**
 * What a field declared unreadable can hold: text, or any JSON value but a bare string (which
 * would read the same as text).
 */
export type UnreadableValue = string | number | boolean | JsonObject | JsonArray;

/** The kind a value of type `T` is encrypted as: `string` for text, `json` for the rest. */
export type KindOf<T extends UnreadableValue> = T extends string ? 'string' : 'json';

/** A decrypted value with its kind. */
export type Plaintext = { [K in UnreadableKind]: { kind: K; value: KindValue[K] } }[UnreadableKind];

interface Codec<K extends UnreadableKind> {
  encode(value: KindValue[K]): string;
  decode(text: string): KindValue[K];
  /** Whether `value` is a value of this kind. */
  holds(value: unknown): value is KindValue[K];
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (typeof value === 'object' && isPlainObject(value)) return Object.values(value).every(isJsonValue);
  return false;
}

const CODECS: { readonly [K in UnreadableKind]: Codec<K> } = {
  string: {
    encode: value => value,
    decode: text => text,
    holds: (value): value is string => typeof value === 'string',
  },
  json: {
    encode: value => JSON.stringify(value),
    decode: text => JSON.parse(text) as JsonValue,
    holds: isJsonValue,
  },
};

export const UNREADABLE_KINDS = Object.keys(CODECS) as UnreadableKind[];

const TAG_START = '\u0000';

function isUnreadableKind(name: string): name is UnreadableKind {
  return Object.prototype.hasOwnProperty.call(CODECS, name);
}

/** Whether `value` is a value of `kind`: what a field declared `kind` may hold. */
export function holdsKind<K extends UnreadableKind>(kind: K, value: unknown): value is KindValue[K] {
  return (CODECS[kind] as Codec<UnreadableKind>).holds(value);
}

/** The plaintext a value of `kind` is encrypted as. */
export function encodePlaintext<K extends UnreadableKind>(kind: K, value: KindValue[K]): string {
  const text = (CODECS[kind] as Codec<UnreadableKind>).encode(value);
  return kind === 'string' ? text : `${TAG_START}${kind}:${text}`;
}

/** A decrypted plaintext as the value and kind it was encoded from. */
export function decodePlaintext(text: string): Plaintext {
  if (!text.startsWith(TAG_START)) return { kind: 'string', value: text };
  const end = text.indexOf(':');
  const kind = end === -1 ? '' : text.slice(TAG_START.length, end);
  if (!isUnreadableKind(kind) || kind === 'string') {
    throw new Error(`decodePlaintext: unknown plaintext kind "${kind}"`);
  }
  return { kind, value: (CODECS[kind] as Codec<UnreadableKind>).decode(text.slice(end + 1)) } as Plaintext;
}
