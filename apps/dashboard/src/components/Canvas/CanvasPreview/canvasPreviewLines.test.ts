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
      { text: 'People choose how artifacts open.' },
      { text: 'Choices', strong: true },
      { text: 'Dialog', marker: '•' },
      { text: 'Side panel', marker: '•' },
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
    expect(lines).toEqual([{ text: 'Ask @Sara about the doc' }, { text: 'After the image' }]);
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
    expect(lines.map(line => line.text)).toEqual(['Parent', 'Child', 'Second']);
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
