import type { CanvasPreviewLine } from '../../Canvas/CanvasPreview/canvasPreviewLines';
import { parseUnifiedDiff } from '../../AIScreen/Workspace/reviewDiff';
import type { DiffLine } from '../../AIScreen/Workspace/reviewDiff';

export const PREVIEW_TEXT_BYTES = 256 * 1024;

const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const QUOTE_RE = /^>\s?(.*)$/;
const FENCE_RE = /^\s*(```|~~~)/;
const RULE_RE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const TASK_RE = /^\[[ xX]\]\s+/;

const TAG_RE = /<[^<>]*>/g;

function withoutTags(text: string): string {
  let previous: string;
  let current = text;
  do {
    previous = current;
    current = current.replace(TAG_RE, '');
  } while (current !== previous);
  return current;
}

function plainInline(text: string): string {
  return withoutTags(text)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])[*_]([^*_]+)[*_](?=$|[^\w*])/g, '$1$2')
    .trim();
}

function withoutFrontMatter(lines: string[]): string[] {
  if (lines[0]?.trim() !== '---') return lines;
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
  return end === -1 ? lines : lines.slice(end + 1);
}

export function markdownPreviewLines(markdown: string, limit: number): CanvasPreviewLine[] {
  const result: CanvasPreviewLine[] = [];
  let inCode = false;
  for (const raw of withoutFrontMatter(markdown.replace(/\r\n?/g, '\n').split('\n'))) {
    if (result.length >= limit) break;
    if (FENCE_RE.test(raw)) {
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      if (raw.trim()) result.push({ kind: 'code', text: raw.replace(/\t/g, '  '), depth: 0 });
      continue;
    }
    if (!raw.trim() || RULE_RE.test(raw)) continue;
    const heading = HEADING_RE.exec(raw.trim());
    if (heading) {
      const text = plainInline(heading[2] ?? '');
      const level = Math.min((heading[1] ?? '#').length, 3) as 1 | 2 | 3;
      if (text) result.push({ kind: 'heading', text, depth: 0, level });
      continue;
    }
    const list = LIST_RE.exec(raw);
    if (list) {
      const indent = (list[1] ?? '').replace(/\t/g, '  ').length;
      const marker = /^\d/.test(list[2] ?? '') ? `${(list[2] ?? '').replace(/\D/g, '')}.` : '•';
      const text = plainInline((list[3] ?? '').replace(TASK_RE, ''));
      if (text)
        result.push({ kind: 'list', text, depth: Math.min(Math.floor(indent / 2), 3), marker });
      continue;
    }
    const quote = QUOTE_RE.exec(raw.trim());
    if (quote) {
      const text = plainInline(quote[1] ?? '');
      if (text) result.push({ kind: 'quote', text, depth: 0 });
      continue;
    }
    const text = plainInline(raw);
    if (text) result.push({ kind: 'text', text, depth: 0 });
  }
  return result;
}

export interface DiffPreview {
  files: number;
  added: number;
  removed: number;
  lines: DiffLine[];
}

export function diffPreview(patch: string, lineLimit: number): DiffPreview | null {
  const files = parseUnifiedDiff(patch);
  if (files.length === 0) return null;
  return {
    files: files.length,
    added: files.reduce((sum, file) => sum + file.added, 0),
    removed: files.reduce((sum, file) => sum + file.removed, 0),
    lines: files
      .flatMap(file => file.lines.filter(line => line.kind !== 'meta'))
      .slice(0, lineLimit),
  };
}
