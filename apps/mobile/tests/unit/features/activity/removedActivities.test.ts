import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { getRemovedActivityIds } from '@/src/features/activity/domain/activitySelectors';

const row = (id: string, updatedAt: number): { id: string; updatedAt: number } => ({
  id,
  updatedAt,
});

describe('getRemovedActivityIds', (): void => {
  const held = [row('new', 40), row('gone', 30), row('kept', 20), row('older', 10)];

  it('finds rows missing from the stretch a full page covers', (): void => {
    const page = [row('new', 40), row('kept', 20)];
    assert.deepEqual([...getRemovedActivityIds(held, page, true)], ['gone']);
  });

  it('treats a short page as the end of the list', (): void => {
    const page = [row('new', 40), row('kept', 20)];
    assert.deepEqual([...getRemovedActivityIds(held, page, false)], ['gone', 'older']);
  });

  it('says nothing about rows newer than the cursor a page starts from', (): void => {
    assert.deepEqual([...getRemovedActivityIds(held, [row('kept', 20)], false, 30)], ['older']);
  });
});
