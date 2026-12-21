import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseGuests } from '@/src/features/calls/model/guests';

describe('parseGuests', () => {
  it('splits a pasted list, lowercases, and reads names around addresses', () => {
    assert.deepEqual(parseGuests('A@X.com, Jane Doe <jane@y.org>; b@z.io', []), {
      added: ['a@x.com', 'jane@y.org', 'b@z.io'],
      invalid: [],
    });
  });

  it('skips ones already added and repeats', () => {
    assert.deepEqual(parseGuests('a@x.com a@x.com c@x.com', ['a@x.com']), {
      added: ['c@x.com'],
      invalid: [],
    });
  });

  it('returns entries that are not addresses', () => {
    assert.deepEqual(parseGuests('nope@x, ok@x.com', []), {
      added: ['ok@x.com'],
      invalid: ['nope@x'],
    });
  });
});
