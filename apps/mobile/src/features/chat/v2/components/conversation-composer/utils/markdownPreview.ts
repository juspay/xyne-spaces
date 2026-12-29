import { markdownLinksToLabels } from '@/src/utils/markdownNativePreparation';

const INLINE_IMAGE_GUARD_PATTERN = /\u2060/g;

/** Drops the marks and language of each closed code block, reading the text once. */
const unwrapCodeFences = (markdown: string): string => {
  let text = '';
  let cursor = 0;
  for (;;) {
    const open = markdown.indexOf('```', cursor);
    if (open < 0) break;
    let start = open + 3;
    while (/[\w-]/.test(markdown.charAt(start))) start += 1;
    if (markdown[start] === '\n') start += 1;
    const close = markdown.indexOf('```', start);
    if (close < 0) break;
    text += markdown.slice(cursor, open) + markdown.slice(start, close);
    cursor = close + 3;
  }
  return text + markdown.slice(cursor);
};

export const stripMarkdownForPreview = (markdown: string): string => {
  if (!markdown) return '';

  const text = unwrapCodeFences(
    markdown.replace(INLINE_IMAGE_GUARD_PATTERN, '').replace(/\r\n/g, '\n'),
  )
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s{0,3}>\s?/gm, '');

  return markdownLinksToLabels(text)
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/^\s{0,3}[-+*]\s+/gm, '• ')
    .replace(/^\s{0,3}(\d+)[.)]\s+/gm, '$1. ')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
};
