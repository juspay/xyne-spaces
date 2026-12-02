import type { ClientEncryptionManifest, ClientManifestRule } from './client-manifest.js';
import { holdsKind, type Plaintext, type UnreadableKind } from '../enc-contracts/unreadable-kind.js';
import { matchesRoute, normalizeRequestPath } from '../enc-contracts/route-match.js';
import { isCiphertextValue } from './field-decrypt.js';

export type FieldEncryptor = (field: Plaintext, fieldName: string) => Promise<string>;

/**
 * The kind of each field the request's contract marks unreadable (`fieldKinds` of a mutator's
 * contract or of a route's request contract). Undefined when the request has no contract.
 */
export type FieldKinds = Readonly<Record<string, UnreadableKind>>;

/**
 * REQUEST rule for `method` + `path`. `path` may carry a query string and the `/api`
 * prefix; both are stripped so client and server match the same way.
 */
export function findRequestRule(
  manifest: ClientEncryptionManifest,
  method: string,
  path: string,
): ClientManifestRule | undefined {
  const normalizedPath = normalizeRequestPath(path);
  return manifest.rules.find(
    rule => rule.type === 'REQUEST' && matchesRoute(rule.value, method, normalizedPath),
  );
}

/** MUTATOR rule for the Zero mutator `name` ("conversations.send"). */
export function findMutatorRule(
  manifest: ClientEncryptionManifest,
  name: string,
): ClientManifestRule | undefined {
  return manifest.rules.find(rule => rule.type === 'MUTATOR' && rule.value === name);
}

/**
 * Whether the client encrypts top-level field `key` under `rule`: every field a
 * `plaintextFields` rule does not list, the fields a `fields` rule marks `client: true`.
 * Undefined for a field a `fields` rule does not name.
 */
export function clientEncryptsField(rule: ClientManifestRule, key: string): boolean | undefined {
  if (rule.plaintextFields) return !rule.plaintextFields.includes(key);
  return rule.fields?.[key]?.client;
}

/**
 * The value of field `key` to encrypt, with its kind, or null when it is sent as it is. The rule
 * says whether the field is encrypted; the contract says what kind of value it holds. A field
 * the contract does not mark is not encrypted. Without a contract, only text is (the rules
 * written before contracts name text fields only). Nothing is encrypted for an absent value, an
 * empty string, or a value that is already ciphertext; a value that is not of the field's kind
 * is refused, since sending it would put plaintext where the server expects ciphertext.
 */
function fieldToEncrypt(rule: ClientManifestRule, kinds: FieldKinds | undefined, key: string, value: unknown): Plaintext | null {
  if (!clientEncryptsField(rule, key)) return null;
  if (value === undefined || value === null || value === '' || isCiphertextValue(value)) return null;
  if (!kinds) return typeof value === 'string' ? { kind: 'string', value } : null;
  const kind = kinds[key];
  if (!kind) return null;
  if (!holdsKind(kind, value)) throw new Error(`[encryption] ${rule.value}: ${key} is not a ${kind} value`);
  return { kind, value } as Plaintext;
}

/**
 * Encrypt the top-level keys `clientEncryptsField` says the client encrypts, each by its kind in
 * `kinds` (see `fieldToEncrypt`). Keys a `fields` rule does not name are left as-is and returned
 * in `unknownKeys`.
 */
export async function encryptBodyWithRule(
  body: Readonly<Record<string, unknown>>,
  rule: ClientManifestRule,
  kinds: FieldKinds | undefined,
  encrypt: FieldEncryptor,
): Promise<{ body: Record<string, unknown>; unknownKeys: string[] }> {
  const result: Record<string, unknown> = {};
  const unknownKeys: string[] = [];

  for (const [key, value] of Object.entries(body)) {
    if (clientEncryptsField(rule, key) === undefined) unknownKeys.push(key);
    const field = fieldToEncrypt(rule, kinds, key, value);
    result[key] = field ? await encrypt(field, key) : value;
  }

  return { body: result, unknownKeys };
}

/**
 * FormData counterpart of encryptBodyWithRule; mutates `formData` with `set`. File/Blob
 * entries are never touched and are not reported as unknown (they are file parts, not
 * body fields). FormData values are text, so every field is encrypted as a string.
 */
export async function encryptFormDataWithRule(
  formData: FormData,
  rule: ClientManifestRule,
  encrypt: FieldEncryptor,
): Promise<{ unknownKeys: string[] }> {
  const unknownKeys: string[] = [];

  // Snapshot first: `set` while iterating would reorder entries.
  const entries: Array<[string, string]> = [];
  formData.forEach((value, key) => {
    if (typeof value === 'string') entries.push([key, value]);
  });

  for (const [key, value] of entries) {
    const encrypted = clientEncryptsField(rule, key);
    if (encrypted === undefined) {
      if (!unknownKeys.includes(key)) unknownKeys.push(key);
      continue;
    }
    if (encrypted && value.length > 0) {
      formData.set(key, await encrypt({ kind: 'string', value }, key));
    }
  }

  return { unknownKeys };
}
