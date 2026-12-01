import type { ClientEncryptionManifest, ClientManifestRule } from './client-manifest.js';
import { encryptableFieldValue, type EncryptedFieldType, type EncryptedFieldValue } from './field-codec.js';
import { matchesRoute, normalizeRequestPath } from '../enc-contracts/route-match.js';

export type FieldEncryptor = (field: EncryptedFieldValue, fieldName: string) => Promise<string>;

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

/** The type top-level field `key` is encrypted as under `rule`: `json` when listed in `jsonFields`. */
export function clientFieldType(rule: ClientManifestRule, key: string): EncryptedFieldType {
  return rule.jsonFields?.includes(key) ? 'json' : 'string';
}

/**
 * Encrypt the top-level keys `clientEncryptsField` says the client encrypts: non-empty strings,
 * and any non-null value of a `jsonFields` field. Keys a `fields` rule does not name are left
 * as-is and returned in `unknownKeys`.
 */
export async function encryptBodyWithRule(
  body: Readonly<Record<string, unknown>>,
  rule: ClientManifestRule,
  encrypt: FieldEncryptor,
): Promise<{ body: Record<string, unknown>; unknownKeys: string[] }> {
  const result: Record<string, unknown> = {};
  const unknownKeys: string[] = [];

  for (const [key, value] of Object.entries(body)) {
    const encrypted = clientEncryptsField(rule, key);
    if (encrypted === undefined) unknownKeys.push(key);
    const field = encrypted ? encryptableFieldValue(clientFieldType(rule, key), value) : null;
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
      formData.set(key, await encrypt({ type: 'string', value }, key));
    }
  }

  return { unknownKeys };
}
