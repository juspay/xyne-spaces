import test from 'node:test';
import assert from 'node:assert/strict';

import { insertPageWithBreaks } from '../dist/utils/paginatedCacheUtils.js';

const ORDER_BY = [
  { field: 'lastActivityAt', direction: 'desc' },
  { field: 'channelId', direction: 'desc' },
];

// channel_stats rows: keyed on channelId, no `id` column.
const statsRow = (channelId, lastActivityAt) => ({ channelId, lastActivityAt });

test('refreshing page 1 keeps rows whose table is not keyed on id', () => {
  const cached = [statsRow('c', 30), statsRow('b', 20), statsRow('a', 10)];
  const fresh = [statsRow('d', 40), statsRow('c', 30), statsRow('b', 20)];

  const merged = insertPageWithBreaks(cached, fresh, null, 3, 'forward', ORDER_BY, ['channelId']);

  assert.deepEqual(
    merged.map(row => row.channelId),
    // `a` left page 1, so the refresh drops it from the window.
    ['d', 'c', 'b'],
  );
});

test('a row that moved within page 1 appears once, at its new position', () => {
  const cached = [statsRow('c', 30), statsRow('b', 20)];
  const fresh = [statsRow('b', 50), statsRow('c', 30)];

  const merged = insertPageWithBreaks(cached, fresh, null, 2, 'forward', ORDER_BY, ['channelId']);

  assert.deepEqual(
    merged.map(row => [row.channelId, row.lastActivityAt]),
    [
      ['b', 50],
      ['c', 30],
    ],
  );
});

test('rows keyed on id merge as before without key columns', () => {
  const cached = [{ id: '2', at: 2 }, { id: '1', at: 1 }];
  const fresh = [{ id: '3', at: 3 }, { id: '2', at: 2 }];

  const merged = insertPageWithBreaks(cached, fresh, null, 2, 'forward', [
    { field: 'at', direction: 'desc' },
  ]);

  assert.deepEqual(
    merged.map(row => row.id),
    ['3', '2'],
  );
});
