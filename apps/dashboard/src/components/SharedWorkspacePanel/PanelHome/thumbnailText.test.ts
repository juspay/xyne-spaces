import { describe, expect, it } from 'vitest';
import { diffPreview, markdownPreviewLines } from './thumbnailText';

describe('markdownPreviewLines', () => {
  it('keeps headings, lists, quotes and text in order without markdown marks', () => {
    const lines = markdownPreviewLines(
      [
        '# Phase 8 **release** checklist',
        '',
        'Ship the [panel](https://x.test) by `Friday`.',
        '- [x] Cards',
        '  - Thumbnails',
        '2. Review',
        '> Keep it simple',
        '---',
        '#### Deep heading',
      ].join('\n'),
      20,
    );
    expect(lines).toEqual([
      { kind: 'heading', text: 'Phase 8 release checklist', depth: 0, level: 1 },
      { kind: 'text', text: 'Ship the panel by Friday.', depth: 0 },
      { kind: 'list', text: 'Cards', depth: 0, marker: '•' },
      { kind: 'list', text: 'Thumbnails', depth: 1, marker: '•' },
      { kind: 'list', text: 'Review', depth: 0, marker: '2.' },
      { kind: 'quote', text: 'Keep it simple', depth: 0 },
      { kind: 'heading', text: 'Deep heading', depth: 0, level: 3 },
    ]);
  });

  it('skips front matter, shows code lines without fences and stops at the limit', () => {
    const lines = markdownPreviewLines(
      ['---', 'title: x', '---', '```ts', 'const a = 1;', '```', 'one', 'two', 'three'].join('\n'),
      3,
    );
    expect(lines).toEqual([
      { kind: 'code', text: 'const a = 1;', depth: 0 },
      { kind: 'text', text: 'one', depth: 0 },
      { kind: 'text', text: 'two', depth: 0 },
    ]);
  });

  it('removes html tags fully, nested ones included', () => {
    expect(
      markdownPreviewLines('Hi <b>there</b> <<script>script>alert(1)<</script>/script>', 5),
    ).toEqual([{ kind: 'text', text: 'Hi there alert(1)', depth: 0 }]);
  });

  it('returns nothing for blank text', () => {
    expect(markdownPreviewLines('\n\n  \n', 5)).toEqual([]);
  });
});

describe('diffPreview', () => {
  const patch = [
    'diff --git a/a.ts b/a.ts',
    '--- a/a.ts',
    '+++ b/a.ts',
    '@@ -1,2 +1,2 @@',
    ' keep',
    '-old',
    '+new',
    'diff --git a/b.ts b/b.ts',
    '--- a/b.ts',
    '+++ b/b.ts',
    '@@ -1 +1,2 @@',
    '+added',
  ].join('\n');

  it('counts files and changed lines and keeps the first lines without hunk headers', () => {
    const preview = diffPreview(patch, 3);
    expect(preview).toMatchObject({ files: 2, added: 2, removed: 1 });
    expect(preview?.lines.map(line => [line.kind, line.text])).toEqual([
      ['context', 'keep'],
      ['remove', 'old'],
      ['add', 'new'],
    ]);
  });

  it('returns null for text that is not a patch', () => {
    expect(diffPreview('hello', 5)).toBeNull();
  });
});
