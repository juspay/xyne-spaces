import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { COLLAPSED_LINES } from '@/src/features/conversation/constants';
import { flatCollapse } from '@/src/features/conversation/model/collapse';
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
});
