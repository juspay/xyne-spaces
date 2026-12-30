import { describe, expect, it, jest } from '@jest/globals';

import {
  persistActivitySnapshot,
  readActivitySnapshot,
  removeFromActivitySnapshots,
} from '@/src/utils/activitySnapshotCache';

jest.mock('@/src/features/activity/domain/activitySelectors', () => ({
  selectActivitiesForWorkspace: (activities: unknown[]) => activities,
}));
jest.mock('@xyne/shared', () => ({}));

const DAY_MS = 24 * 60 * 60 * 1000;
const row = (id: string, ageMs: number) => ({ id, updatedAt: Date.now() - ageMs });
const savedIds = (tab: 'all' | 'replies') =>
  readActivitySnapshot('u1', 'w1', tab)?.activities.map(({ id }) => id);

describe('activity snapshot', () => {
  it('forgets a deleted activity on every tab', () => {
    for (const tab of ['all', 'replies'] as const) {
      persistActivitySnapshot('u1', 'w1', tab, [row('a', 1), row('b', 2)], null, false);
    }
    removeFromActivitySnapshots('u1', 'w1', new Set(['a']));

    expect(savedIds('all')).toEqual(['b']);
    expect(savedIds('replies')).toEqual(['b']);
  });

  it('does not keep week-old rows past the first page when it is saved again', () => {
    const firstPageEnd = { id: 'a', updatedAt: Date.now() - 8 * DAY_MS };
    const rows = [firstPageEnd, row('older', 9 * DAY_MS)];
    persistActivitySnapshot('u1', 'w1', 'all', rows, firstPageEnd, true);

    expect(savedIds('all')).toEqual(['a']);
  });
});
