/**
 * How an encrypted field's value is turned into the plaintext that is encrypted, and back.
 *
 * Every encrypted field is declared as one of two types: `string` (text columns) or `json`
 * (jsonb columns). Each type has its own codec. A string's plaintext is the string itself; a
 * JSON value's plaintext is its JSON text behind a tag, so whoever decrypts it can rebuild the
 * value without knowing the column: read paths stay config-free, as they are for ciphertext.
 */

import { decryptField, encryptField, isCiphertextValue } from './field-decrypt.js';
import type { TransitKeyring } from './keyring.js';

export type JsonPrimitive = string | number | boolean | null;
export type JsonArray = JsonValue[];
export type JsonObject = { [key: string]: JsonValue };
export type JsonValue = JsonPrimitive | JsonArray | JsonObject;

export type EncryptedFieldType = 'string' | 'json';

/** A field value tagged with the codec it is encrypted by. */
export type EncryptedFieldValue =
  | { type: 'string'; value: string }
  | { type: 'json'; value: JsonValue };

interface FieldCodec<T extends EncryptedFieldValue> {
  readonly type: T['type'];
  /** Whether a decrypted plaintext was written by this codec. */
  owns(plaintext: string): boolean;
  encode(value: T['value']): string;
  decode(plaintext: string): T['value'];
}

/**
 * Tag in front of a JSON value's plaintext. Postgres text cannot hold NUL, so no string
 * field's plaintext starts with it. Rust counterpart: `field_codec::JSON_TAG`.
 */
const JSON_TAG = '\u0000json:';

const stringCodec: FieldCodec<{ type: 'string'; value: string }> = {
  type: 'string',
  owns: plaintext => !plaintext.startsWith(JSON_TAG),
  encode: value => value,
  decode: plaintext => plaintext,
};

const jsonCodec: FieldCodec<{ type: 'json'; value: JsonValue }> = {
  type: 'json',
  owns: plaintext => plaintext.startsWith(JSON_TAG),
  encode: value => JSON_TAG + JSON.stringify(value),
  decode: plaintext => JSON.parse(plaintext.slice(JSON_TAG.length)) as JsonValue,
};

/** The plaintext an encrypted field value is encrypted as. */
export function encodeFieldValue(field: EncryptedFieldValue): string {
  return field.type === 'json' ? jsonCodec.encode(field.value) : stringCodec.encode(field.value);
}

/** A decrypted plaintext as the field value it was encoded from. */
export function decodeFieldPlaintext(plaintext: string): EncryptedFieldValue {
  return jsonCodec.owns(plaintext)
    ? { type: 'json', value: jsonCodec.decode(plaintext) }
    : { type: 'string', value: stringCodec.decode(plaintext) };
}

/** A decrypted plaintext as the value its field holds. */
export function decodeFieldValue(plaintext: string): JsonValue {
  return decodeFieldPlaintext(plaintext).value;
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Whether `value` is plain JSON data: no class instances (Date, Prisma.JsonNull), no functions. */
export function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (typeof value === 'object' && isPlainObject(value)) return Object.values(value).every(isJsonValue);
  return false;
}

/**
 * What to encrypt for a field declared `type`, or null when there is nothing to encrypt: no
 * value, an empty string, a value that is already ciphertext, or a value of another type
 * (a string field holding a number, a JSON field holding a Prisma null sentinel).
 */
export function encryptableFieldValue(type: EncryptedFieldType, value: unknown): EncryptedFieldValue | null {
  if (isCiphertextValue(value)) return null;
  if (type === 'string') {
    return typeof value === 'string' && value.length > 0 ? { type: 'string', value } : null;
  }
  return value !== null && isJsonValue(value) ? { type: 'json', value } : null;
}

/** The declared type of `field` in a table config: `json` when listed in `jsonFields`. */
export function encryptedFieldType(config: { jsonFields?: readonly string[] }, field: string): EncryptedFieldType {
  return config.jsonFields?.includes(field) ? 'json' : 'string';
}

/** Transit-encrypts a field value for the server. */
export function encryptFieldValue(field: EncryptedFieldValue, keyring: TransitKeyring, fieldName?: string): Promise<string> {
  return encryptField(encodeFieldValue(field), keyring, fieldName);
}

/** Decrypts transit ciphertext to the value its field holds. */
export async function decryptFieldValue(ciphertext: string, keyring: TransitKeyring): Promise<JsonValue> {
  return decodeFieldValue(await decryptField(ciphertext, keyring));
}
