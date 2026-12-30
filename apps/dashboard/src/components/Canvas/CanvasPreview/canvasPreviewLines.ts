import type { PartialBlock } from '@blocknote/core';

export type CanvasPreviewKind = 'heading' | 'text' | 'list' | 'quote' | 'code';

export interface CanvasPreviewLine {
  kind: CanvasPreviewKind;
  text: string;
  depth: number;
  level?: 1 | 2 | 3;
  marker?: string;
}

type InlineItem = {
  type?: unknown;
  text?: unknown;
  content?: unknown;
  props?: { username?: unknown; groupName?: unknown };
};

const TEXT_BLOCKS = new Set(['paragraph', 'toggleListItem']);

const headingLevel = (block: PartialBlock): 1 | 2 | 3 => {
  const level = (block.props as { level?: unknown } | undefined)?.level;
  return level === 1 || level === 2 ? level : 3;
};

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

const blockLine = (
  block: PartialBlock,
  number: number,
  depth: number,
): CanvasPreviewLine | null => {
  const raw = inlineText(block.content);
  const text = block.type === 'codeBlock' ? raw.trim() : raw.replace(/\s+/g, ' ').trim();
  if (!text) return null;
  switch (block.type) {
    case 'heading':
      return { kind: 'heading', text, depth, level: headingLevel(block) };
    case 'bulletListItem':
      return { kind: 'list', text, depth, marker: '•' };
    case 'numberedListItem':
      return { kind: 'list', text, depth, marker: `${number}.` };
    case 'checkListItem':
      return {
        kind: 'list',
        text,
        depth,
        marker: (block.props as { checked?: boolean } | undefined)?.checked ? '☑' : '☐',
      };
    case 'quote':
      return { kind: 'quote', text, depth };
    case 'codeBlock':
      return { kind: 'code', text, depth };
    default:
      return block.type === undefined || TEXT_BLOCKS.has(block.type)
        ? { kind: 'text', text, depth }
        : null;
  }
};

export const canvasPreviewLines = (blocks: PartialBlock[], limit: number): CanvasPreviewLine[] => {
  const lines: CanvasPreviewLine[] = [];
  const walk = (level: PartialBlock[], depth: number): void => {
    let number = 0;
    for (const block of level) {
      if (lines.length >= limit) return;
      number = block.type === 'numberedListItem' ? number + 1 : 0;
      const line = blockLine(block, number, depth);
      if (line) lines.push(line);
      if (Array.isArray(block.children) && block.children.length > 0) {
        walk(block.children as PartialBlock[], depth + 1);
      }
    }
  };
  walk(blocks, 0);
  return lines;
};
