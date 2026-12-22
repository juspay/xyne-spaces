import { isCiphertextValue } from '@xyne/shared';
import type { ExtractFileResult } from '@/services/encryption/types';

/**
 * The encryption service's answer to a `brain-*` extract, refused unless every piece of written text in it is
 * ciphertext. An encryption service older than the `brain-*` profiles passes `brain.sealed` through as the
 * transformer built it, in plaintext: storing that would put titles and page text in the database and the search
 * index unencrypted, with nothing failing. The message names fields, never values.
 */
export function sealedExtract(result: ExtractFileResult, itemId: string): ExtractFileResult & { brain: NonNullable<ExtractFileResult['brain']> } {
  const { brain } = result;
  if (!brain) {
    throw new Error(`brain: the encryption service returned no index data for item ${itemId}: the encryption service and the transformer must both know the brain-* extract profiles`);
  }
  const isPlaintext = (value: unknown): boolean =>
    Array.isArray(value) ? value.some(isPlaintext) : typeof value === 'string' && !isCiphertextValue(value);
  const unsealed = Object.entries({ chunks: result.chunks, ...brain.sealed })
    .filter(([, value]) => isPlaintext(value))
    .map(([field]) => field);
  if (unsealed.length > 0) {
    throw new Error(`brain: the encryption service returned unencrypted text for item ${itemId} (${unsealed.join(', ')}): it is older than the brain-* extract profiles, deploy it first`);
  }
  return { ...result, brain };
}
