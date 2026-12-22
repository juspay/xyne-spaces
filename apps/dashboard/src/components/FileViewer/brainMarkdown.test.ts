import { describe, expect, it } from 'vitest';
import { brainLinkTarget, kbPathFor, linkifyBrainMarkdown } from './brainMarkdown';

describe('linkifyBrainMarkdown', () => {
  it('links footnote sources, reference definitions and wiki links', () => {
    const page = [
      'Zero was replaced [sync][1].[^1]',
      '',
      '- 2026-12-01 [[zero-outage|Zero outage]] — it broke',
      '| [[sync-engine\\|Sync engine]] | done |',
      'See [[vespa]].',
      '',
      '[1]: [[sync-engine|Sync engine]]',
      '[^1]: s_9ac31e07b2d4 · 2026-12-03',
    ].join('\n');
    expect(linkifyBrainMarkdown(page).split('\n')).toEqual([
      'Zero was replaced [sync][1].[^1]',
      '',
      '- 2026-12-01 [Zero outage](#brain-page:zero-outage) — it broke',
      '| [Sync engine](#brain-page:sync-engine) | done |',
      'See [vespa](#brain-page:vespa).',
      '',
      '[1]: #brain-page:sync-engine',
      '[^1]: [s_9ac31e07b2d4](#brain-source:s_9ac31e07b2d4) · 2026-12-03',
    ]);
  });

  it('leaves code, longer ids and other text alone', () => {
    const md = ['```', '[[x]] s_9ac31e07b2d4', '```', '`s_9ac31e07b2d4` s_9ac31e07b2d4ff xs_9ac31e07b2d4', 'plain'].join('\n');
    expect(linkifyBrainMarkdown(md)).toBe(md);
  });
});

describe('brainLinkTarget', () => {
  it('reads only well-formed brain links', () => {
    expect(brainLinkTarget('#brain-source:s_9ac31e07b2d4')).toEqual({ kind: 'source', id: 's_9ac31e07b2d4' });
    expect(brainLinkTarget('#brain-page:sync-engine')).toEqual({ kind: 'page', id: 'sync-engine' });
    expect(brainLinkTarget('#brain-source:nope')).toBeNull();
    expect(brainLinkTarget('https://example.com')).toBeNull();
    expect(brainLinkTarget(undefined)).toBeNull();
  });
});

describe('kbPathFor', () => {
  it('opens the file under the KB screen in use', () => {
    const url = '/W1/knowledge-base/_/U1/root/fd/item?version=2';
    expect(kbPathFor(url, '/W1/knowledge-base/_/U1/root/fd/other')).toBe(url);
    expect(kbPathFor(url, '/W1/ai/knowledge/_/U1/root/fd/other')).toBe('/W1/ai/knowledge/_/U1/root/fd/item?version=2');
  });
});
