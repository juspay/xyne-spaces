import { unpackExtract, type BrainExtractProfile } from '@xyne/brain-core';
import { isCiphertextValue } from '@xyne/shared';
import { assertPlain } from '@xyne/transform/utils/brain/answer';
import type { ExtractFileResult } from '@/services/encryption/types';

/**
 * The encryption service's answer to a `brain-*` extract, by field, refused unless every text in it is ciphertext and
 * the rest is only ids, digests, dates and fixed words (the transformer checks that too):
 * storing plaintext would put titles and page text in the database and the search index unencrypted, with nothing
 * failing. The messages never quote a value.
 */
export function sealedExtract(result: ExtractFileResult, itemId: string, profile: BrainExtractProfile): ReturnType<typeof unpackExtract> {
  const { brain, chunks } = result;
  if (!brain?.texts) {
    throw new Error(`brain: no index data for item ${itemId}: the transformer must know the brain-* extract profiles`);
  }
  if (!chunks.every((text) => isCiphertextValue(text))) {
    throw new Error(`brain: the encryption service returned unencrypted text for item ${itemId}`);
  }
  assertPlain(profile, brain.plain);
  return unpackExtract({ chunks, brain });
}
