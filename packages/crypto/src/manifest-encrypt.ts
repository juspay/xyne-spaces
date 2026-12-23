import type { RequestFieldPath } from '@xyne/spec';
import type { ClientEncryptionManifest, ClientManifestRule } from './client-manifest.js';

export type FieldEncryptor = (value: string, fieldName: string) => Promise<string>;

// No manifest exists in this build (getClientManifest() is always null), so no rule ever matches
// and nothing is encrypted.

export function findRequestRule(
  _manifest: ClientEncryptionManifest,
  _method: string,
  _path: string,
): ClientManifestRule | undefined {
  return undefined;
}

export function findMutatorRule(_manifest: ClientEncryptionManifest, _name: string): ClientManifestRule | undefined {
  return undefined;
}

export function ruleSkipsTransform(_rule: ClientManifestRule): boolean {
  return false;
}

export function clientEncryptsPath(_rule: ClientManifestRule, _path: RequestFieldPath): boolean | undefined {
  return undefined;
}

export function clientEncryptsField(_rule: ClientManifestRule, _key: string): boolean | undefined {
  return undefined;
}

export async function encryptBodyWithRule(
  body: Record<string, unknown>,
  _rule: ClientManifestRule,
  _encrypt: FieldEncryptor,
): Promise<{ body: Record<string, unknown>; unknownKeys: string[] }> {
  return { body, unknownKeys: [] };
}

/** Encrypts one file of a multipart field into its transit container (same name and type). */
export type FileEncryptor = (file: File, fieldName: string) => Promise<File>;

export async function encryptFormDataWithRule(
  _formData: FormData,
  _rule: ClientManifestRule,
  _encrypt: FieldEncryptor,
  _encryptFile?: FileEncryptor,
): Promise<{ unknownKeys: string[] }> {
  return { unknownKeys: [] };
}
