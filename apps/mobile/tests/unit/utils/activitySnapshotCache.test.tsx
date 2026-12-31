import { describe, expect, it, jest } from '@jest/globals';

import {
  mergeActivitiesIntoSnapshot,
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
    removeFromActivitySnapshots('u1', 'w1', ({ id }) => id === 'a');

    expect(savedIds('all')).toEqual(['b']);
    expect(savedIds('replies')).toEqual(['b']);
  });

  it('saves the first page and what a push added, not the rows past it', () => {
    const firstPageEnd = row('end', 8 * DAY_MS);
    const rows = [row('pushed', 1), row('a', DAY_MS), firstPageEnd, row('older', 9 * DAY_MS)];
    persistActivitySnapshot('u1', 'w1', 'all', rows, firstPageEnd, true);

    expect(savedIds('all')).toEqual(['pushed', 'a', 'end']);
  });

  it('keeps what a push adds before the list was ever opened', () => {
    mergeActivitiesIntoSnapshot('u2', 'w1', [row('pushed', 1)]);

    expect(readActivitySnapshot('u2', 'w1', 'all')?.activities).toHaveLength(1);
  });
});
