import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { COLLAPSED_LINES } from '@/src/features/conversation/constants/message-rows';
import { collapseOf, flatCollapse } from '@/src/features/conversation/model/collapse';
import type { ChatPaintRow } from '@/src/features/chat/v2/paint/chatPaint.types';

const BODY_WIDTH = 300;

const row = (text: string, overrides: Partial<ChatPaintRow> = {}): ChatPaintRow =>
  ({
    rowKind: 'OTHER_USER',
    isDeleted: false,
    body: { markdown: text, plainText: text },
    ...overrides,
  }) as ChatPaintRow;

const LONG = 'word '.repeat(400).trim();

describe('flatCollapse', () => {
  it('folds a long message to the flat layout’s lines', () => {
    assert.deepEqual(flatCollapse(row(LONG), BODY_WIDTH), {
      isCollapsible: true,
      collapsedLines: COLLAPSED_LINES,
    });
  });

  it('folds a long paragraph with a link in it, whose link stays plain', () => {
    const lorem = 'lorem '.repeat(80);
    const text = `${lorem}https://github.com/a/b/pull/1 ${lorem}`.trim();
    assert.equal(flatCollapse(row(text), BODY_WIDTH).isCollapsible, true);
  });

  it('leaves a short message whole', () => {
    assert.equal(flatCollapse(row('hi'), BODY_WIDTH).isCollapsible, false);
  });

  it('never folds a deleted or empty message', () => {
    assert.equal(flatCollapse(row(LONG, { isDeleted: true }), BODY_WIDTH).isCollapsible, false);
    assert.equal(flatCollapse(row('   '), BODY_WIDTH).isCollapsible, false);
  });

  it('folds sooner on a narrower body, where the same words take more lines', () => {
    const medium = 'word '.repeat(140).trim();
    assert.equal(flatCollapse(row(medium), BODY_WIDTH).isCollapsible, true);
    assert.equal(flatCollapse(row(medium), BODY_WIDTH * 3).isCollapsible, false);
  });

  it('counts the words only, so a long code block alone leaves the message whole', () => {
    const code = Array.from({ length: 60 }, (_, index) => `line ${index}`).join('\n');
    assert.equal(
      flatCollapse(row(`look:\n\n\`\`\`\n${code}\n\`\`\``), BODY_WIDTH).isCollapsible,
      false,
    );
    assert.equal(
      flatCollapse(row(`${LONG}\n\n\`\`\`\n${code}\n\`\`\``), BODY_WIDTH).isCollapsible,
      true,
    );
  });

  it('folds a body with code on the same line count its fold walks, so it always hides words', () => {
    const run = (lines: number): string => Array.from({ length: lines }, () => 'word').join('\n');
    const body = (lines: number): string =>
      Array.from({ length: 4 }, () => run(lines)).join('\n\n```\nx\n```\n\n');
    // 4 runs of 3 lines are 12, inside the fold's 11 and its buffer of 3.
    assert.equal(flatCollapse(row(body(3)), BODY_WIDTH).isCollapsible, false);
    assert.equal(flatCollapse(row(body(4)), BODY_WIDTH).isCollapsible, true);
  });
});

describe('collapseOf', () => {
  it('matches flatCollapse and works it out once per row and width', () => {
    const long = row(LONG);
    const collapse = collapseOf(long, BODY_WIDTH);
    assert.deepEqual(collapse, flatCollapse(long, BODY_WIDTH));
    assert.equal(collapseOf(long, BODY_WIDTH), collapse);
    assert.notEqual(collapseOf(long, BODY_WIDTH * 3), collapse);
  });
});
