import { coversPath, formatRequestPath, parseRequestPath, type RequestFieldPath } from '@xyne/spec';
import type { ClientEncryptionManifest, ClientManifestRule } from './client-manifest.js';
import { isMoreSpecificRoute, matchesRoute, normalizeRequestPath } from './route-match.js';

export type FieldEncryptor = (value: string, fieldName: string) => Promise<string>;

/**
 * REQUEST rule for `method` + `path`. `path` may carry a query string and the `/api`
 * prefix; both are stripped so client and server match the same way. Where two rules' routes
 * match (`/tickets/bulk-tags` and `/tickets/:ticketId`), the more specific one: a literal
 * segment beats a `:param`, whatever the rules' order.
 */
export function findRequestRule(
  manifest: ClientEncryptionManifest,
  method: string,
  path: string,
): ClientManifestRule | undefined {
  const normalizedPath = normalizeRequestPath(path);
  let found: ClientManifestRule | undefined;
  for (const rule of manifest.rules) {
    if (rule.type !== 'REQUEST' || !matchesRoute(rule.value, method, normalizedPath)) continue;
    if (!found || isMoreSpecificRoute(rule.value, found.value)) found = rule;
  }
  return found;
}

/** MUTATOR rule for the Zero mutator `name` ("conversations.send"). */
export function findMutatorRule(
  manifest: ClientEncryptionManifest,
  name: string,
): ClientManifestRule | undefined {
  return manifest.rules.find(rule => rule.type === 'MUTATOR' && rule.value === name);
}

/**
 * Whether `rule` is a REQUEST rule marked `skipTransform`: the route skips the encryption
 * service, so its body is sent as it is. MUTATOR rules never skip.
 */
export function ruleSkipsTransform(rule: ClientManifestRule): boolean {
  return rule.type === 'REQUEST' && rule.skipTransform === true;
}

const plaintextPaths = new WeakMap<ClientManifestRule, RequestFieldPath[]>();

/** A `plaintextFields` rule's paths ("a.b.d", "items[].id"); a name that is not a path is taken as a top-level field. */
function plaintextPathsOf(rule: ClientManifestRule & { plaintextFields: string[] }): RequestFieldPath[] {
  let paths = plaintextPaths.get(rule);
  if (!paths) {
    paths = rule.plaintextFields.map((field) => parseRequestPath(field) ?? [field]);
    plaintextPaths.set(rule, paths);
  }
  return paths;
}

/**
 * Whether the client encrypts the leaf at `path` (array elements as `[]`) under `rule`: every leaf
 * no path of a `plaintextFields` rule covers (a listed path covers every leaf under it); the
 * top-level fields a `fields` rule marks `client: true`. Undefined for a top-level field a
 * `fields` rule does not name; a `fields` rule encrypts nothing below the top level.
 */
export function clientEncryptsPath(rule: ClientManifestRule, path: RequestFieldPath): boolean | undefined {
  if (ruleSkipsTransform(rule)) return false;
  if (rule.plaintextFields) {
    return !plaintextPathsOf(rule as ClientManifestRule & { plaintextFields: string[] }).some((listed) => coversPath(listed, path));
  }
  if (path.length > 1) return false;
  return rule.fields?.[path[0] ?? '']?.client;
}

/** clientEncryptsPath for top-level field `key`. */
export function clientEncryptsField(rule: ClientManifestRule, key: string): boolean | undefined {
  return clientEncryptsPath(rule, [key]);
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/** `value` (at `path` in the body) with every leaf the rule has the client encrypt encrypted. */
async function encryptLeaves(value: unknown, path: string[], rule: ClientManifestRule, encrypt: FieldEncryptor): Promise<unknown> {
  if (Array.isArray(value)) return Promise.all(value.map((item) => encryptLeaves(item, [...path, '[]'], rule, encrypt)));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = await encryptLeaves(item, [...path, key], rule, encrypt);
    return out;
  }
  return clientEncryptsPath(rule, path) && typeof value === 'string' && value.length > 0
    ? encrypt(value, formatRequestPath(path))
    : value;
}

/**
 * Encrypt the leaves, at any depth, `clientEncryptsPath` says the client encrypts (non-empty
 * strings only). Top-level keys a `fields` rule does not name are left as-is and returned in
 * `unknownKeys`. A `skipTransform` REQUEST rule returns `body` itself, untouched.
 */
export async function encryptBodyWithRule(
  body: Record<string, unknown>,
  rule: ClientManifestRule,
  encrypt: FieldEncryptor,
): Promise<{ body: Record<string, unknown>; unknownKeys: string[] }> {
  if (ruleSkipsTransform(rule)) return { body, unknownKeys: [] };
  const unknownKeys = Object.keys(body).filter((key) => clientEncryptsField(rule, key) === undefined);
  const result = (await encryptLeaves(body, [], rule, encrypt)) as Record<string, unknown>;
  return { body: result, unknownKeys };
}

/**
 * FormData counterpart of encryptBodyWithRule; mutates `formData` with `set`. File/Blob
 * entries are never touched and are not reported as unknown (they are file parts, not
 * body fields). A `skipTransform` REQUEST rule leaves `formData` untouched.
 */
export async function encryptFormDataWithRule(
  formData: FormData,
  rule: ClientManifestRule,
  encrypt: FieldEncryptor,
): Promise<{ unknownKeys: string[] }> {
  if (ruleSkipsTransform(rule)) return { unknownKeys: [] };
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
      formData.set(key, await encrypt(value, key));
    }
  }

  return { unknownKeys };
}
