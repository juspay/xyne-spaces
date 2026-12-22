import { sealedExtract } from '../brainExtractGuard';
import type { ExtractFileResult } from '@/services/encryption/types';

const sealed = (n = 28) => `ENC:v1|key1|${Buffer.alloc(n, 7).toString('base64')}`;
const answer = (over: Record<string, unknown> = {}) =>
  ({ chunks: [], size: 1, brain: { plain: { slug: 'a' }, sealed: { title: sealed(), identifiers: [sealed()], oneLiner: null } }, ...over }) as unknown as ExtractFileResult;

describe('sealedExtract', () => {
  it('accepts an answer whose text is all ciphertext, an absent field included', () => {
    expect(sealedExtract(answer({ chunks: [sealed(60)] }), 'i1').brain.plain).toEqual({ slug: 'a' });
  });

  it('refuses plaintext from an older encryption service, naming the field and never the text', () => {
    const old = answer({ brain: { plain: {}, sealed: { title: 'Secret launch', identifiers: [sealed(), 'acme'] } } });
    expect(() => sealedExtract(old, 'i1')).toThrow(/unencrypted text for item i1 \(title, identifiers\)/);
    expect(() => sealedExtract(old, 'i1')).not.toThrow(/Secret|acme/);
  });

  it('refuses plaintext chunks, and an answer with no brain data', () => {
    expect(() => sealedExtract(answer({ chunks: ['call text'] }), 'i1')).toThrow(/\(chunks\)/);
    expect(() => sealedExtract(answer({ brain: undefined }), 'i1')).toThrow(/no index data/);
  });
});
