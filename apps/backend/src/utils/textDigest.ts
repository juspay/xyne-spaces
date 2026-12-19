import { createHash } from 'node:crypto';
import { UnreadableString, derive } from '@xyne/spec';
import { deriveFactsFor } from '@/services/encryption/facts';

/** The `textDigest` fact of text the caller holds in plaintext: sha256 hex, as the extractor computes it. */
export function plainTextDigest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * The `textDigest` fact of stored column values (`table` names them for errors and metrics), so
 * "did it change?" is decided without reading the text: a sealed value's digest comes from the
 * encryption service (one call for all of them), a plaintext one (a column still on the decrypt
 * list) is hashed here. Undefined for null / undefined.
 */
export async function textDigestsOf(
  table: string,
  values: readonly (UnreadableString | string | null | undefined)[],
  workspaceId: string,
): Promise<(string | undefined)[]> {
  const sealed = values.flatMap((value, index) => (value instanceof UnreadableString ? [{ index, value }] : []));
  const facts = sealed.length > 0
    ? await deriveFactsFor(table, ['value'], sealed.map(({ value }) => ({ value })), { value: { textDigest: derive.textDigest } }, workspaceId)
    : [];
  const digests: (string | undefined)[] = values.map((value) => (typeof value === 'string' ? plainTextDigest(value) : undefined));
  sealed.forEach(({ index }, i) => {
    const digest = facts[i]?.value?.textDigest;
    digests[index] = typeof digest === 'string' ? digest : undefined;
  });
  return digests;
}
