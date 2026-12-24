import { sealedExtract } from '../brainExtractGuard';
import type { ExtractFileResult } from '@/services/encryption/types';

/** A source's extract as the transformer answers it: all its text in `chunks`, and which is which by position. */
const source = {
  chunks: ['Secret launch\n\n# Secret launch\n\nWe ship on Friday.', 'Secret launch'],
  brain: { plain: { chunkSpans: ['L1-4'] }, texts: { chunks: [0], title: 1, identifiers: [] } },
};
/** As the encryption service returns it: every chunk encrypted, the rest as the transformer built it. */
const sealed = (text: string) => `ENC:v1|key1|${Buffer.from(text.padEnd(28)).toString('base64')}`;
const answer = (over: Record<string, unknown> = {}) => ({ ...source, chunks: source.chunks.map(sealed), size: 1, ...over }) as unknown as ExtractFileResult;

describe('sealedExtract', () => {
  it("gives each field its own text, a source's chunks apart from its title", () => {
    const { chunks, plain, sealed: texts } = sealedExtract(answer(), 'i1', 'brain-source');
    expect(texts['title']).toBe(sealed('Secret launch'));
    expect(chunks).toHaveLength((plain['chunkSpans'] as string[]).length);
    expect(chunks).not.toContain(texts['title']);
  });

  it('refuses an answer with any text unencrypted, without quoting it', () => {
    const [first, ...rest] = source.chunks;
    const open = answer({ chunks: [first, ...rest.map(sealed)] });
    expect(() => sealedExtract(open, 'i1', 'brain-source')).toThrow(/unencrypted text for item i1/);
    expect(() => sealedExtract(open, 'i1', 'brain-source')).not.toThrow(/launch|Friday/);
  });

  it('refuses words in the readable half, without quoting them', () => {
    const worded = answer({ brain: { ...source.brain, plain: { chunkSpans: ['L1-4', 'Secret launch'] } } });
    expect(() => sealedExtract(worded, 'i1', 'brain-source')).toThrow(/readable half of a brain-source extract is refused/);
    expect(() => sealedExtract(worded, 'i1', 'brain-source')).not.toThrow(/launch/);
  });

  it('refuses an answer with no brain data, or with a text missing', () => {
    expect(() => sealedExtract(answer({ brain: undefined }), 'i1', 'brain-source')).toThrow(/no index data/);
    expect(() => sealedExtract(answer({ chunks: [] }), 'i1', 'brain-source')).toThrow(/missing/);
  });
});
