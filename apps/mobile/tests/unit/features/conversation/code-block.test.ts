import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  CODE_FOLDED_PANEL_HEIGHT,
  CODE_FRAME_GAP_ABOVE,
  CODE_FRAME_PADDING,
  CODE_HEADER_HEIGHT,
  CODE_LINE_HEIGHT,
  CODE_PANEL_PADDING_Y,
  MESSAGE_BODY_LINE_HEIGHT,
} from '@/src/features/conversation/constants/message-rows';
import {
  bodyPartsOf,
  codeFrameHeight,
  codeLines,
  codeRows,
  estimateCodeBodyHeight,
  foldBodyParts,
  rowTokens,
  splitBodyParts,
  splitCodeFences,
  tokenizeCode,
  wrapCodeLine,
  type BodyPart,
} from '@/src/features/conversation/model/code-block';
import type { ChatPaintRow } from '@/src/features/chat/v2/paint/chatPaint.types';

const hasCodeFence = (markdown: string): boolean =>
  splitCodeFences(markdown).some(part => part.kind === 'code');

/** A wrapped line as the frame draws it: each row's indent, then its slice. */
const drawn = (line: string, chars: number): string[] =>
  wrapCodeLine(line, chars).map(row => ' '.repeat(row.indent) + line.slice(row.start, row.end));

/** A line's coloured runs as `kind:text`. */
const colours = (line: string, language: string | null = 'ts'): string[] =>
  (tokenizeCode([line], language)[0] ?? [])
    .filter(token => token.kind !== 'plain')
    .map(token => `${token.kind}:${line.slice(token.start, token.end)}`);

describe('splitCodeFences', () => {
  it('cuts words and blocks apart, with the language and no blank edges', () => {
    assert.deepEqual(splitCodeFences('found it:\n\n```ts\nconst a = 1;\n```\n\nafter'), [
      { kind: 'prose', markdown: 'found it:' },
      { kind: 'code', code: 'const a = 1;', language: 'ts' },
      { kind: 'prose', markdown: 'after' },
    ]);
  });

  it('reads tildes and longer fences, closing only on the same character', () => {
    assert.deepEqual(splitCodeFences('~~~~ python title\n```\nx\n~~~~'), [
      { kind: 'code', code: '```\nx', language: 'python' },
    ]);
  });

  it('runs an open block to the end and takes the fence’s indent off', () => {
    assert.deepEqual(splitCodeFences('a\n  ```\n  x\n    y'), [
      { kind: 'prose', markdown: 'a' },
      { kind: 'code', code: 'x\n  y', language: null },
    ]);
  });

  it('leaves a block inside a list item to the shared renderer', () => {
    const markdown = '1. run\n   ```sh\n   npm i\n   ```\n2. next';
    assert.deepEqual(splitCodeFences(markdown), [{ kind: 'prose', markdown }]);
    assert.equal(hasCodeFence('- a\n\n```sh\nnpm i\n```'), true);
  });

  it('is not fooled by inline code or a fence four spaces in', () => {
    assert.equal(hasCodeFence('``` inline ` code ```'), false);
    assert.equal(hasCodeFence('    ```\n    x\n    ```'), false);
  });
});

describe('tokenizeCode', () => {
  it('colours keywords, strings, numbers, function and type names', () => {
    assert.deepEqual(colours('import { createPaymentId } from "./ids";'), [
      'keyword:import',
      'keyword:from',
      'string:"./ids"',
    ]);
    assert.deepEqual(colours('retry(order: Order, 2.5)'), [
      'function:retry',
      'type:Order',
      'number:2.5',
    ]);
  });

  it('leaves a quote that never closes as a character', () => {
    assert.deepEqual(colours("let a = 'b"), ['keyword:let']);
  });

  it('reads each language’s keywords and comments', () => {
    assert.deepEqual(colours('def run(): # note', 'py'), [
      'keyword:def',
      'function:run',
      'comment:# note',
    ]);
    assert.deepEqual(colours('func main() // note', 'go'), [
      'keyword:func',
      'function:main',
      'comment:// note',
    ]);
    assert.deepEqual(colours('SELECT id FROM t -- note', 'sql'), [
      'keyword:SELECT',
      'keyword:FROM',
      'comment:-- note',
    ]);
    assert.deepEqual(colours('if [ "#" ]; then # note', 'sh'), [
      'keyword:if',
      'string:"#"',
      'keyword:then',
      'comment:# note',
    ]);
    assert.deepEqual(colours('{"a": true, "b": 1}', 'json'), [
      'string:"a"',
      'string:"b"',
      'number:1',
    ]);
  });

  it('carries a block comment over the lines until it closes', () => {
    const kinds = tokenizeCode(['/** a', ' */ const'], 'ts').map(line =>
      line.map(token => token.kind),
    );
    assert.deepEqual(kinds, [['comment'], ['comment', 'plain', 'keyword']]);
  });

  it('colours nothing without a language or in plain text, and reads YAML as shell', () => {
    assert.deepEqual(colours('const x = f(1)', null), []);
    assert.deepEqual(colours('const x = f(1)', 'txt'), []);
    assert.deepEqual(colours('key: "v" # note', 'yaml'), ['string:"v"', 'comment:# note']);
  });

  it('reads an unknown language by JavaScript’s rules', () => {
    assert.deepEqual(colours('const x = f(1) // y', 'zig'), [
      'keyword:const',
      'function:f',
      'number:1',
      'comment:// y',
    ]);
  });
});

describe('a very long line', () => {
  it('gives each row only its own colour runs', () => {
    const line = `const a = 'one two three four' + call(12345);`;
    const lines = [line, 'return a;'];
    const { rows } = codeRows(lines, 220);
    const drawn = rowTokens(rows, tokenizeCode(lines, 'ts'));
    assert.ok(rows.length > 3);
    drawn.forEach((runs, index) => {
      const row = rows[index]!;
      const text = lines[row.line]!;
      assert.equal(
        runs.map(run => text.slice(run.start, run.end)).join(''),
        text.slice(row.start, row.end),
      );
    });
  });

  it('is coloured without looking for the same missing quote again and again', () => {
    const started = performance.now();
    const [runs] = tokenizeCode([`'${"\\'".repeat(100_000)}`], 'js');
    assert.ok(performance.now() - started < 2000);
    assert.deepEqual(runs, [{ kind: 'plain', start: 0, end: 200_001 }]);
  });
});

describe('wrapCodeLine', () => {
  it('hangs a wrapped line 2 past its indent, breaking at spaces (Figma’s rows)', () => {
    assert.deepEqual(drawn('const a = 1;', 32), ['const a = 1;']);
    assert.deepEqual(drawn('import { createPaymentId } from "./ids";', 32), [
      'import { createPaymentId } from',
      '  "./ids";',
    ]);
    assert.deepEqual(drawn('  const paymentId = attempt.paymentId ?? createPaymentId();', 32), [
      '  const paymentId =',
      '    attempt.paymentId ??',
      '    createPaymentId();',
    ]);
  });

  it('breaks after punctuation when a row has no space, else mid-word', () => {
    assert.deepEqual(drawn('a.b.c.d.e.f.g.h', 6), ['a.b.c.', '  d.e.', '  f.g.', '  h']);
    assert.deepEqual(drawn('abcdefghijkl', 5), ['abcde', '  fgh', '  ijk', '  l']);
  });

  it('never breaks inside the first row’s indent, and keeps the hang to half the row', () => {
    assert.deepEqual(drawn('          abcdefghij', 8), ['    abcd', '    efgh', '    ij']);
    assert.deepEqual(drawn('          abcdefghij', 12), [
      '          ab',
      '      cdefgh',
      '      ij',
    ]);
  });
});

describe('foldBodyParts', () => {
  const prose = (markdown: string): BodyPart => ({ kind: 'prose', markdown });
  const code: BodyPart = { kind: 'code', code: 'x', language: null };
  const lines = (markdown: string): number => Number(markdown);

  it('spends the lines on words only, passing blocks whole', () => {
    assert.deepEqual(foldBodyParts([prose('4'), code, prose('20'), code], 11, lines), [
      prose('4'),
      code,
      { ...prose('20'), lines: 7 },
    ]);
  });

  it('spends a line on a chip line, never cutting it', () => {
    const links: BodyPart = { kind: 'links', segments: [{ kind: 'text', markdown: 'a' }] };
    assert.deepEqual(foldBodyParts([prose('10'), links, prose('5')], 11, lines), [
      prose('10'),
      links,
    ]);
  });

  it('stops before a block when the words before it use the lines up', () => {
    assert.deepEqual(foldBodyParts([prose('11'), code], 11, lines), [
      { ...prose('11'), lines: 11 },
    ]);
  });
});

describe('the height', () => {
  it('fits up to 12 rows, and folds to 256 past them', () => {
    const open = (rows: number): number =>
      CODE_HEADER_HEIGHT + rows * CODE_LINE_HEIGHT + CODE_PANEL_PADDING_Y * 2 + CODE_FRAME_PADDING;
    assert.equal(codeFrameHeight(12, false), open(12));
    assert.equal(
      codeFrameHeight(13, false),
      CODE_HEADER_HEIGHT + CODE_FOLDED_PANEL_HEIGHT + CODE_FRAME_PADDING,
    );
    assert.equal(codeFrameHeight(13, true), open(13));
  });

  it('adds the words, the gap and each block at its fold', () => {
    assert.equal(
      estimateCodeBodyHeight(splitCodeFences('hi\n```\na\nb\n```'), 300, null),
      MESSAGE_BODY_LINE_HEIGHT + CODE_FRAME_GAP_ABOVE + codeFrameHeight(2, false),
    );
    const code = Array.from({ length: 40 }, (_, index) => `line ${index}`).join('\n');
    assert.equal(
      estimateCodeBodyHeight(splitCodeFences(`\`\`\`\n${code}\n\`\`\``), 300, null),
      codeFrameHeight(40, false),
    );
  });
});

describe('bodyPartsOf', () => {
  const paint = (markdown: string): ChatPaintRow => ({ body: { markdown } }) as ChatPaintRow;
  const BODY = 'see:\n\n```ts\nconst a = 1;\n```';

  it('splits a paint row once, as splitBodyParts or splitCodeFences would', () => {
    const row = paint(BODY);
    const parts = bodyPartsOf(row);
    assert.deepEqual(parts, splitBodyParts(BODY));
    assert.equal(bodyPartsOf(row), parts);
    assert.deepEqual(bodyPartsOf(row, false), splitCodeFences(BODY));
    assert.equal(bodyPartsOf(row, false), bodyPartsOf(row, false));
  });

  it('splits each paint row on its own', () => {
    assert.notEqual(bodyPartsOf(paint(BODY)), bodyPartsOf(paint(BODY)));
  });
});

describe('codeRows with maxRows', () => {
  it('lays out only the first rows, the same as the full layout begins', () => {
    const lines = codeLines(Array.from({ length: 40 }, (_, index) => `line ${index}`).join('\n'));
    const full = codeRows(lines, 300);
    const first = codeRows(lines, 300, 13);
    assert.equal(first.rows.length, 13);
    assert.deepEqual(first.rows, full.rows.slice(0, 13));
    assert.equal(first.numberWidth, full.numberWidth);
  });

  it('stops mid-line when a wrapped line runs past the limit', () => {
    const lines = codeLines('x'.repeat(2000));
    assert.equal(codeRows(lines, 300, 3).rows.length, 3);
  });
});
