import { unpackExtract } from '@xyne/brain-core';
import { isCiphertextValue } from '@xyne/shared';
import type { ExtractFileResult } from '@/services/encryption/types';

/**
 * The encryption service's answer to a `brain-*` extract, by field, refused unless every text in it is ciphertext:
 * storing plaintext would put titles and page text in the database and the search index unencrypted, with nothing
 * failing. The messages never quote a value.
 */
export function sealedExtract(result: ExtractFileResult, itemId: string): ReturnType<typeof unpackExtract> {
  const { brain, chunks } = result;
  if (!brain?.texts) {
    throw new Error(`brain: no index data for item ${itemId}: the transformer must know the brain-* extract profiles`);
  }
  if (!chunks.every((text) => isCiphertextValue(text))) {
    throw new Error(`brain: the encryption service returned unencrypted text for item ${itemId}`);
  }
  return unpackExtract({ chunks, brain });
}
