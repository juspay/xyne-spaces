import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  NATIVE_EMPTY_ECHO_WINDOW_MS,
  shouldDeferEmptyReport,
} from '@/src/components/input-composer/utils/native-empty-echo';

const WRITE_AT = 1_700_000_000_000;

describe('shouldDeferEmptyReport', () => {
  it('defers an empty report that would clear text soon after a write', () => {
    assert.equal(
      shouldDeferEmptyReport({
        next: '',
        currentText: 'draft',
        lastWriteAt: WRITE_AT,
        now: WRITE_AT + 10,
      }),
      true,
    );
  });

  it('commits a non-empty report at once', () => {
    assert.equal(
      shouldDeferEmptyReport({
        next: 'draft',
        currentText: 'draf',
        lastWriteAt: WRITE_AT,
        now: WRITE_AT + 10,
      }),
      false,
    );
  });

  it('treats whitespace as a real report, not an echo', () => {
    assert.equal(
      shouldDeferEmptyReport({
        next: ' ',
        currentText: 'draft',
        lastWriteAt: WRITE_AT,
        now: WRITE_AT + 10,
      }),
      false,
    );
  });

  it('commits an empty report when there is nothing to clear', () => {
    for (const currentText of ['', '   ']) {
      assert.equal(
        shouldDeferEmptyReport({
          next: '',
          currentText,
          lastWriteAt: WRITE_AT,
          now: WRITE_AT + 10,
        }),
        false,
      );
    }
  });

  it('commits an empty report once the window after the write has passed', () => {
    assert.equal(
      shouldDeferEmptyReport({
        next: '',
        currentText: 'draft',
        lastWriteAt: WRITE_AT,
        now: WRITE_AT + NATIVE_EMPTY_ECHO_WINDOW_MS,
      }),
      false,
    );
    assert.equal(
      shouldDeferEmptyReport({
        next: '',
        currentText: 'draft',
        lastWriteAt: WRITE_AT,
        now: WRITE_AT + NATIVE_EMPTY_ECHO_WINDOW_MS - 1,
      }),
      true,
    );
  });

  it('commits an empty report when nothing was ever written', () => {
    assert.equal(
      shouldDeferEmptyReport({ next: '', currentText: 'draft', lastWriteAt: 0, now: WRITE_AT }),
      false,
    );
  });
});
