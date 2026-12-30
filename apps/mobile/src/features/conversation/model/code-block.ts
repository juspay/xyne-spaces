import { getLongMessageCollapseModel } from '@/src/features/chat/v2/components/conversation-composer/utils/longMessageCollapse';
import type { ChatPaintRow } from '@/src/features/chat/v2/paint/chatPaint.types';

import {
  CODE_CHAR_WIDTH,
  CODE_FOLD_ROWS,
  CODE_FOLDED_PANEL_HEIGHT,
  CODE_FRAME_GAP_ABOVE,
  CODE_FRAME_GAP_BELOW,
  CODE_FRAME_PADDING,
  CODE_HEADER_HEIGHT,
  CODE_LINE_HEIGHT,
  CODE_NUMBER_COLUMN_WIDTH,
  CODE_NUMBER_GAP,
  CODE_PANEL_PADDING_RIGHT,
  CODE_PANEL_PADDING_Y,
  CODE_TAB_WIDTH,
  CODE_WRAP_INDENT,
  COLLAPSED_LINES,
  MESSAGE_BODY_CHAR_WIDTH,
  MESSAGE_BODY_LINE_HEIGHT,
  SMART_LINK_GAP,
} from '../constants/message-rows';
import { smartLinkLineHeight, splitSmartLinks, type SmartLinkPart } from './smart-link';

/**
 * A body's runs of words, its lines with smart links (see `splitSmartLinks`),
 * and fenced code blocks, which the conversation draws as frames.
 */
export type BodyPart = SmartLinkPart | { kind: 'code'; code: string; language: string | null };

// The fence rules the chat already writes and reads (`buildMarkdownCodeBlock`,
// `markdownNativePreparation`): 3+ backticks or tildes, up to 3 spaces in; a
// block closes on a bare fence of the same character, at least as long.
const FENCE_OPEN = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const LIST_ITEM = /^\s*(?:[-+*]|\d+[.)])\s/;

/** `text` without the blank lines at its end; a regex rereads every run of newlines on the way. */
function dropBlankEnd(text: string): string {
  let end = text.length;
  while (end > 0 && ' \t\n'.includes(text.charAt(end - 1))) end -= 1;
  const newline = text.indexOf('\n', end);
  return newline < 0 ? text : text.slice(0, newline);
}

type CodeFencePart = Exclude<BodyPart, { kind: 'links' }>;

/**
 * The body as the conversation draws it: code blocks, and the words between them
 * with their smart link lines. A link alone is left to its card under the
 * words, so a message that is only a link keeps its plain link.
 */
export function splitBodyParts(markdown: string): BodyPart[] {
  const fenced = splitCodeFences(markdown);
  const parts = fenced.flatMap<BodyPart>(part =>
    part.kind === 'prose' ? splitSmartLinks(part.markdown) : [part],
  );
  const only = parts.length === 1 ? parts[0] : undefined;
  return only?.kind === 'links' && only.segments.length === 1 ? fenced : parts;
}

type PaintParts = { chips?: readonly BodyPart[]; fences?: readonly BodyPart[] };

// Paint rows are immutable, so a row's parts are split once for the row, its
// code frames and its size estimate, and go with the row.
const partsByPaint = new WeakMap<ChatPaintRow, PaintParts>();

/**
 * A paint row's body as `splitBodyParts` reads it, or with `chips` false as
 * `splitCodeFences` does (a forward's or a Flow card's words), split once per row.
 */
export function bodyPartsOf(row: ChatPaintRow, chips = true): readonly BodyPart[] {
  let cached = partsByPaint.get(row);
  if (!cached) {
    cached = {};
    partsByPaint.set(row, cached);
  }
  const markdown = row.body?.markdown ?? '';
  if (chips) return (cached.chips ??= splitBodyParts(markdown));
  return (cached.fences ??= splitCodeFences(markdown));
}

/** Whether the body draws `url` as a chip, so its preview card would repeat it. */
export function chipsLink(parts: readonly BodyPart[], url: string): boolean {
  return parts.some(
    part =>
      part.kind === 'links' &&
      part.segments.some(segment => segment.kind === 'link' && segment.link.url === url),
  );
}

/**
 * The body in order: runs of words (blank edges dropped), and each fenced
 * block's code (less the fence's indent) and language, the info string's
 * first word. A block left open runs to the end, as CommonMark reads it. An
 * indented block inside a list item stays in the words, for the shared
 * renderer to draw within its list.
 */
export function splitCodeFences(markdown: string): CodeFencePart[] {
  if (!markdown.includes('```') && !markdown.includes('~~~')) {
    return markdown.trim() ? [{ kind: 'prose', markdown }] : [];
  }
  const parts: CodeFencePart[] = [];
  const lines = markdown.split('\n');
  let prose: string[] = [];
  let inList = false;
  const pushProse = (): void => {
    const text = prose.join('\n');
    const trimmed = dropBlankEnd(text.replace(/^(?:[ \t]*\n)+/, ''));
    if (text.trim()) parts.push({ kind: 'prose', markdown: trimmed });
    prose = [];
  };

  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? '';
    const open = FENCE_OPEN.exec(line);
    const info = open?.[3] ?? '';
    const marker = open?.[2] ?? '';
    // A backtick in a backtick fence's info string makes it inline code.
    if (!open || (marker[0] === '`' && info.includes('`'))) {
      if (line.trim()) inList = LIST_ITEM.test(line) || (inList && /^\s/.test(line));
      prose.push(line);
      index += 1;
      continue;
    }
    const indent = open[1]?.length ?? 0;
    let close = index + 1;
    for (; close < lines.length; close += 1) {
      const fence = FENCE_CLOSE.exec(lines[close] ?? '')?.[1];
      if (fence && fence[0] === marker[0] && fence.length >= marker.length) break;
    }
    if (indent > 0 && inList) {
      prose.push(...lines.slice(index, close + 1));
      index = close + 1;
      continue;
    }
    pushProse();
    const code = lines.slice(index + 1, close).map(inner => {
      const leading = /^ */.exec(inner)?.[0].length ?? 0;
      return inner.slice(Math.min(leading, indent));
    });
    index = close + 1;
    const language = info.trim().split(/\s+/)[0] || null;
    parts.push({ kind: 'code', code: code.join('\n'), language });
  }
  pushProse();
  return parts;
}

// --- Colours ---

export type CodeTokenKind =
  'plain' | 'keyword' | 'string' | 'number' | 'function' | 'type' | 'comment';

type CodeToken = { kind: CodeTokenKind; start: number; end: number };

type Grammar = readonly [comment: string | null, quotes: string, keywords: string];

// A `//` or `--` language also has `/* */` block comments. One without rules
// here (Java, Kotlin, Swift, Rust...) reads by JavaScript's.
const JS: Grammar = [
  '//',
  `'"\``,
  `as async await break case catch class const continue default delete do else enum export
  extends false finally for from function if implements import in instanceof interface let new
  null of private public readonly return static super switch this throw true try type typeof
  undefined var void while yield`,
];

const GRAMMARS: Record<string, Grammar> = {
  python: [
    '#',
    `'"`,
    `and as async await break class continue def elif else except False finally for from if
    import in is lambda None not or pass raise return self True try while with yield`,
  ],
  go: [
    '//',
    `'"\``,
    `break case const continue default defer else for func go if import interface map nil
    package range return struct switch type var`,
  ],
  // Keywords match in any case.
  sql: [
    '--',
    `'"`,
    `and as asc by case create delete desc distinct drop else end exists from group having in
    insert into is join left limit not null on or order select set table then union update
    values when where with`,
  ],
  bash: ['#', `'"`, 'case do done elif else esac export fi for function if in local then while'],
  json: [null, '"', ''],
};

const ALIASES: Record<string, string> = {
  py: 'python',
  golang: 'go',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  yml: 'bash',
  yaml: 'bash',
  toml: 'bash',
  rb: 'bash',
  ruby: 'bash',
  dockerfile: 'bash',
  txt: 'text',
};

/**
 * Each line's colour runs: keywords, strings (a quote that never closes on
 * its line is only a character), numbers, comments (a block comment carries
 * on to later lines), a name before `(` as a function and a capitalised one
 * as a type. JSON colours only its strings and numbers; plain text nothing.
 */
export function tokenizeCode(lines: readonly string[], language: string | null): CodeToken[][] {
  const word = language?.toLowerCase() ?? 'text';
  const key = ALIASES[word] ?? word;
  // No language, or plain text: nothing to colour.
  if (key === 'text') return lines.map(line => [{ kind: 'plain', start: 0, end: line.length }]);
  const [comment, quotes, words] = GRAMMARS[key] ?? JS;
  const keywords = new Set(words.split(/\s+/));
  const block = comment === '//' || comment === '--';
  let inBlock = false;
  return lines.map(line => {
    const tokens: CodeToken[] = [];
    const push = (kind: CodeTokenKind, start: number, end: number): void => {
      const last = tokens[tokens.length - 1];
      if (last && last.kind === kind && last.end === start) last.end = end;
      else tokens.push({ kind, start, end });
    };
    let index = 0;
    // The quotes with no closing one on the rest of the line, so each is looked for once.
    let unclosed = '';
    if (inBlock) {
      const close = line.indexOf('*/');
      inBlock = close < 0;
      index = inBlock ? line.length : close + 2;
      if (index > 0) push('comment', 0, index);
    }
    while (index < line.length) {
      const char = line[index] ?? '';
      let end = index + 1;
      let kind: CodeTokenKind = 'plain';
      if (comment && line.startsWith(comment, index)) {
        end = line.length;
        kind = 'comment';
      } else if (block && line.startsWith('/*', index)) {
        const close = line.indexOf('*/', index + 2);
        inBlock = close < 0;
        end = inBlock ? line.length : close + 2;
        kind = 'comment';
      } else if (quotes.includes(char) && !unclosed.includes(char)) {
        let close = index + 1;
        while (close < line.length && line[close] !== char) close += line[close] === '\\' ? 2 : 1;
        if (close < line.length) {
          end = close + 1;
          kind = 'string';
        } else unclosed += char;
      } else if (/\d/.test(char) && !/[\w$]/.test(line[index - 1] ?? '')) {
        end = index + (/^\d+(?:\.\d+)?/.exec(line.slice(index, index + 32))?.[0].length ?? 1);
        kind = 'number';
      } else if (/[A-Za-z_$]/.test(char)) {
        while (end < line.length && /[\w$]/.test(line[end] ?? '')) end += 1;
        const name = line.slice(index, end);
        let next = end;
        while (line[next] === ' ') next += 1;
        if (key === 'json') kind = 'plain';
        else if (keywords.has(key === 'sql' ? name.toLowerCase() : name)) kind = 'keyword';
        else if (line[next] === '(') kind = 'function';
        else if (/^[A-Z]/.test(name)) kind = 'type';
      }
      push(kind, index, end);
      index = end;
    }
    return tokens;
  });
}

// --- Rows ---

type Row = { start: number; end: number; indent: number };

/** The code's lines as drawn: tabs set to their columns, so a row can count characters. */
export function codeLines(code: string): string[] {
  return code.split('\n').map(raw => {
    let line = '';
    for (const char of raw.replace(/\r$/, '')) {
      line += char === '\t' ? ' '.repeat(CODE_TAB_WIDTH - (line.length % CODE_TAB_WIDTH)) : char;
    }
    return line;
  });
}

/**
 * The lines laid out in a frame `frameWidth` wide: the number column
 * (Figma's 34, wider when the numbers need it) and the rows, numbered on
 * each line's first. RN text has no hanging indent, so lines wrap here,
 * where a mono font makes every character the same width. With `maxRows`,
 * only the first rows are laid out (what a folded frame shows, and enough
 * to tell that it folds).
 */
export function codeRows(
  lines: readonly string[],
  frameWidth: number,
  maxRows = Infinity,
): { numberWidth: number; rows: Array<Row & { line: number; number: number | null }> } {
  const digits = String(lines.length).length;
  const numberWidth = Math.max(
    CODE_NUMBER_COLUMN_WIDTH,
    CODE_NUMBER_GAP + digits * CODE_CHAR_WIDTH,
  );
  const textWidth = frameWidth - CODE_FRAME_PADDING * 2 - numberWidth - CODE_PANEL_PADDING_RIGHT;
  const charsPerRow = Math.floor(textWidth / CODE_CHAR_WIDTH);
  const rows: Array<Row & { line: number; number: number | null }> = [];
  for (let line = 0; line < lines.length && rows.length < maxRows; line += 1) {
    wrapCodeLine(lines[line] ?? '', charsPerRow).forEach((row, index) => {
      rows.push({ ...row, line, number: index === 0 ? line + 1 : null });
    });
  }
  return { numberWidth, rows: rows.length > maxRows ? rows.slice(0, maxRows) : rows };
}

/**
 * The colour runs each row draws, cut to the row. A line's runs are read once
 * for all its rows: a long line has thousands of both.
 */
export function rowTokens(
  rows: ReadonlyArray<Row & { line: number }>,
  tokens: readonly CodeToken[][],
): CodeToken[][] {
  let line = -1;
  let first = 0;
  return rows.map(row => {
    if (row.line !== line) first = 0;
    line = row.line;
    const runs = tokens[line] ?? [];
    while ((runs[first]?.end ?? Infinity) <= row.start) first += 1;
    const cut: CodeToken[] = [];
    for (let index = first; (runs[index]?.start ?? Infinity) < row.end; index += 1) {
      const { kind, start, end } = runs[index]!;
      cut.push({ kind, start: Math.max(start, row.start), end: Math.min(end, row.end) });
    }
    return cut;
  });
}

const BREAK_AFTER = new Set(',;:.()[]{}<>=+-*/&|!?');

/**
 * A line cut into rows of at most `charsPerRow` characters. Each row after
 * the first is indented by the line's own leading spaces plus 2, but never
 * past half the row. A row ends at its last space (dropped), else after its
 * last punctuation mark, else mid-word; never inside the first row's indent.
 * Only a monospace font's single-width characters count right (see `CODE_CHAR_WIDTH`).
 */
export function wrapCodeLine(line: string, charsPerRow: number): Row[] {
  const limit = Math.max(1, Math.floor(charsPerRow));
  const lead = /^ */.exec(line)?.[0].length ?? 0;
  const indent = Math.min(lead + CODE_WRAP_INDENT, Math.floor(limit / 2));
  const rows: Row[] = [];
  // An indent as wide as the row would leave the first row blank, so it loses all but half a row.
  let start = lead >= limit ? lead - Math.floor(limit / 2) : 0;
  while (rows.length === 0 || start < line.length) {
    const rowIndent = rows.length === 0 ? 0 : indent;
    const max = start + limit - rowIndent;
    if (line.length <= max) {
      rows.push({ start, end: line.length, indent: rowIndent });
      break;
    }
    const from = rows.length === 0 ? lead : start;
    let breakAt = max;
    while (breakAt > from && line[breakAt] !== ' ') breakAt -= 1;
    if (breakAt === from) {
      breakAt = max;
      while (breakAt > from && !BREAK_AFTER.has(line[breakAt - 1] ?? '')) breakAt -= 1;
      if (breakAt === from) breakAt = max;
    }
    let end = breakAt;
    while (end > start && line[end - 1] === ' ') end -= 1;
    rows.push({ start, end, indent: rowIndent });
    start = breakAt;
    while (line[start] === ' ') start += 1;
  }
  return rows;
}

// --- Height and the message's fold ---

export function codePanelHeight(rowCount: number, expanded: boolean): number {
  if (!expanded && rowCount > CODE_FOLD_ROWS) return CODE_FOLDED_PANEL_HEIGHT;
  return rowCount * CODE_LINE_HEIGHT + CODE_PANEL_PADDING_Y * 2;
}

export function codeFrameHeight(rowCount: number, expanded: boolean): number {
  return CODE_HEADER_HEIGHT + codePanelHeight(rowCount, expanded) + CODE_FRAME_PADDING;
}

/** The lines a run of words takes in the flat body, by the same estimate its fold reads. */
export function proseLineCount(markdown: string, bodyWidth: number): number {
  return getLongMessageCollapseModel({
    markdown,
    maxWidth: bodyWidth,
    charWidth: MESSAGE_BODY_CHAR_WIDTH,
    collapsedLines: COLLAPSED_LINES,
  }).estimatedLineCount;
}

export function partGap(previous: BodyPart | undefined, part: BodyPart): number {
  if (!previous) return 0;
  if (part.kind === 'code') return CODE_FRAME_GAP_ABOVE;
  return previous.kind === 'code' ? CODE_FRAME_GAP_BELOW : SMART_LINK_GAP;
}

/** The lines a part spends of a fold: a chip line one, a block none (it folds on its own). */
export function partLineCount(part: BodyPart, lineCount: (markdown: string) => number): number {
  if (part.kind === 'prose') return lineCount(part.markdown);
  return part.kind === 'links' ? 1 : 0;
}

/** Words may be cut to `lines`; a block or a chip line is always whole. */
export type FoldedPart = BodyPart & { lines?: number };

/**
 * The parts a folded message shows. Its lines are spent on words only: a
 * block is bounded by its own fold, so it passes whole and the message's cut
 * never runs through it. The words that use the lines up end the fold.
 */
export function foldBodyParts(
  parts: readonly BodyPart[],
  lines: number,
  lineCount: (markdown: string) => number,
): FoldedPart[] {
  const shown: FoldedPart[] = [];
  let left = lines;
  for (const part of parts) {
    const count = partLineCount(part, lineCount);
    if (part.kind === 'prose' && count >= left) return [...shown, { ...part, lines: left }];
    shown.push(part);
    left -= count;
    if (left <= 0) return shown;
  }
  return shown;
}

/** A body drawn in parts' height for the row estimate; with `collapsedLines`, what the fold shows. */
export function estimateCodeBodyHeight(
  parts: readonly BodyPart[],
  bodyWidth: number,
  collapsedLines: number | null,
): number {
  const lineCount = (markdown: string): number => proseLineCount(markdown, bodyWidth);
  const shown: readonly FoldedPart[] =
    collapsedLines === null ? parts : foldBodyParts(parts, collapsedLines, lineCount);
  return shown.reduce((total, part, index) => {
    const height =
      part.kind === 'code'
        ? codeFrameHeight(
            // A folded frame's height is fixed, so rows past the fold need no wrapping.
            codeRows(codeLines(part.code), bodyWidth, CODE_FOLD_ROWS + 1).rows.length,
            false,
          )
        : part.kind === 'links'
          ? smartLinkLineHeight(part.segments, bodyWidth)
          : (part.lines ?? lineCount(part.markdown)) * MESSAGE_BODY_LINE_HEIGHT;
    return total + partGap(shown[index - 1], part) + height;
  }, 0);
}
