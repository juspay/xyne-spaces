import { describe, expect, it } from 'vitest';
import type { PartialBlock } from '@blocknote/core';
import { canvasPreviewLines, withoutRepeatedTitle } from './canvasPreviewLines';

const block = (type: string, text: string, extra: Partial<PartialBlock> = {}): PartialBlock =>
  ({ type, content: [{ type: 'text', text, styles: {} }], ...extra }) as PartialBlock;

describe('canvasPreviewLines', () => {
  it('turns headings, paragraphs and lists into preview lines', () => {
    const lines = canvasPreviewLines(
      [
        block('paragraph', 'People choose how artifacts open.'),
        block('heading', 'Choices'),
        block('bulletListItem', 'Dialog'),
        block('bulletListItem', 'Side panel'),
      ],
      10,
    );
    expect(lines).toEqual([
      { kind: 'text', text: 'People choose how artifacts open.', depth: 0 },
      { kind: 'heading', text: 'Choices', depth: 0, level: 3 },
      { kind: 'list', text: 'Dialog', depth: 0, marker: '•' },
      { kind: 'list', text: 'Side panel', depth: 0, marker: '•' },
    ]);
  });

  it('keeps heading levels, quotes and code blocks', () => {
    const lines = canvasPreviewLines(
      [
        block('heading', 'Plan', { props: { level: 1 } } as Partial<PartialBlock>),
        block('heading', 'Scope', { props: { level: 2 } } as Partial<PartialBlock>),
        block('quote', 'Ship it'),
        block('codeBlock', 'const a = 1;\nconst b = 2;'),
      ],
      10,
    );
    expect(lines).toEqual([
      { kind: 'heading', text: 'Plan', depth: 0, level: 1 },
      { kind: 'heading', text: 'Scope', depth: 0, level: 2 },
      { kind: 'quote', text: 'Ship it', depth: 0 },
      { kind: 'code', text: 'const a = 1;\nconst b = 2;', depth: 0 },
    ]);
  });

  it('numbers consecutive numbered items and restarts after other blocks', () => {
    const lines = canvasPreviewLines(
      [
        block('numberedListItem', 'One'),
        block('numberedListItem', 'Two'),
        block('paragraph', 'Break'),
        block('numberedListItem', 'Again'),
      ],
      10,
    );
    expect(lines.map(line => line.marker)).toEqual(['1.', '2.', undefined, '1.']);
  });

  it('marks checked and unchecked items', () => {
    const lines = canvasPreviewLines(
      [
        block('checkListItem', 'Done', { props: { checked: true } } as Partial<PartialBlock>),
        block('checkListItem', 'Open', { props: { checked: false } } as Partial<PartialBlock>),
      ],
      10,
    );
    expect(lines.map(line => line.marker)).toEqual(['☑', '☐']);
  });

  it('keeps link text and mentions, and skips empty and media blocks', () => {
    const lines = canvasPreviewLines(
      [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Ask ', styles: {} },
            { type: 'mention', props: { username: 'Sara' } },
            { type: 'text', text: ' about ', styles: {} },
            {
              type: 'link',
              href: 'https://x.test',
              content: [{ type: 'text', text: 'the doc', styles: {} }],
            },
          ],
        } as unknown as PartialBlock,
        block('paragraph', '   '),
        { type: 'image', props: { url: 'https://x.test/a.png' } } as PartialBlock,
        block('paragraph', 'After the image'),
      ],
      10,
    );
    expect(lines.map(line => line.text)).toEqual(['Ask @Sara about the doc', 'After the image']);
  });

  it('includes nested items and stops at the limit', () => {
    const lines = canvasPreviewLines(
      [
        block('bulletListItem', 'Parent', { children: [block('bulletListItem', 'Child')] }),
        block('paragraph', 'Second'),
        block('paragraph', 'Third'),
      ],
      3,
    );
    expect(lines.map(line => [line.text, line.depth])).toEqual([
      ['Parent', 0],
      ['Child', 1],
      ['Second', 0],
    ]);
  });
});

describe('withoutRepeatedTitle', () => {
  it('drops a first heading that repeats the title', () => {
    const blocks = [block('heading', 'Release plan'), block('paragraph', 'Body')];
    expect(withoutRepeatedTitle(blocks, 'Release plan')).toEqual([blocks[1]]);
  });

  it('keeps a first heading that differs from the title', () => {
    const blocks = [block('heading', 'Overview'), block('paragraph', 'Body')];
    expect(withoutRepeatedTitle(blocks, 'Release plan')).toBe(blocks);
  });
});
