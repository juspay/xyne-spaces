import type { PartialBlock } from '@blocknote/core';

export interface CanvasPreviewLine {
  text: string;
  marker?: string;
  strong?: boolean;
}

type InlineItem = {
  type?: unknown;
  text?: unknown;
  content?: unknown;
  props?: { username?: unknown; groupName?: unknown };
};

const TEXT_BLOCKS = new Set(['paragraph', 'quote', 'toggleListItem', 'codeBlock']);

const inlineItemText = (item: unknown): string => {
  if (typeof item === 'string') return item;
  if (typeof item !== 'object' || item === null) return '';
  const inline = item as InlineItem;
  if (typeof inline.text === 'string') return inline.text;
  if (inline.type === 'link') return inlineText(inline.content);
  if (inline.type === 'mention') {
    const name = inline.props?.username || inline.props?.groupName;
    return typeof name === 'string' && name ? `@${name}` : '';
  }
  return '';
};

export const inlineText = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as unknown[]).map(inlineItemText).join('');
};

export const withoutRepeatedTitle = (
  blocks: PartialBlock[],
  title: string | undefined,
): PartialBlock[] => {
  const [first, ...rest] = blocks;
  if (!first || first.type !== 'heading' || rest.length === 0 || !title) return blocks;
  const heading = inlineText(first.content).trim().toLowerCase();
  const normalizedTitle = title.trim().toLowerCase();
  if (!heading) return blocks;
  return normalizedTitle === heading || normalizedTitle.startsWith(`${heading} `) ? rest : blocks;
};

const blockLine = (block: PartialBlock, number: number): CanvasPreviewLine | null => {
  const text = inlineText(block.content).replace(/\s+/g, ' ').trim();
  if (!text) return null;
  switch (block.type) {
    case 'heading':
      return { text, strong: true };
    case 'bulletListItem':
      return { text, marker: '•' };
    case 'numberedListItem':
      return { text, marker: `${number}.` };
    case 'checkListItem':
      return {
        text,
        marker: (block.props as { checked?: boolean } | undefined)?.checked ? '☑' : '☐',
      };
    default:
      return block.type === undefined || TEXT_BLOCKS.has(block.type) ? { text } : null;
  }
};

export const canvasPreviewLines = (blocks: PartialBlock[], limit: number): CanvasPreviewLine[] => {
  const lines: CanvasPreviewLine[] = [];
  const walk = (level: PartialBlock[]): void => {
    let number = 0;
    for (const block of level) {
      if (lines.length >= limit) return;
      number = block.type === 'numberedListItem' ? number + 1 : 0;
      const line = blockLine(block, number);
      if (line) lines.push(line);
      if (Array.isArray(block.children) && block.children.length > 0) {
        walk(block.children as PartialBlock[]);
      }
    }
  };
  walk(blocks);
  return lines;
};
