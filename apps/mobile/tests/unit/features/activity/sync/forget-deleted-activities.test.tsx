import { beforeEach, expect, it, jest } from '@jest/globals';

const mockForgetRows = jest.fn();
const mockStorage = new Map<string, string>();

jest.mock('@xyne/shared', () => ({
  ActivityClassification: {
    ACTIONABLE: 'ACTIONABLE',
    FYI: 'FYI',
    PENDING: 'PENDING',
    SKIP: 'SKIP',
  },
}));
jest.mock('@/src/machines/queryCacheMachine', () => ({
  forgetSavedRows: (isForgotten: unknown) => mockForgetRows(isForgotten),
}));
jest.mock('@/src/services/localStorage', () => ({
  getJson: (key: string) => JSON.parse(mockStorage.get(key) ?? 'null'),
  setJson: (key: string, value: unknown) => void mockStorage.set(key, JSON.stringify(value)),
}));
jest.mock('@/src/zero/queries', () => ({
  queries: { userActivitiesPaginatedV2: (args: unknown) => args },
}));

import { forgetDeletedActivities } from '@/src/features/activity/sync/forgetDeletedActivities';
import type { ActivityTab } from '@/src/features/activity/domain/activityTypes';
import { persistActivitySnapshot, readActivitySnapshot } from '@/src/utils/activitySnapshotCache';

const HOUR_MS = 60 * 60 * 1000;
const row = (id: string, ageMs = HOUR_MS, more: object = {}) => ({
  id,
  actorAction: 'replied',
  updatedAt: Date.now() - ageMs,
  ...more,
});
const save = (tab: ActivityTab, ...rows: object[]): void =>
  persistActivitySnapshot('u1', 'w1', tab, rows, null, false);
const savedIds = (tab: ActivityTab) =>
  readActivitySnapshot('u1', 'w1', tab)?.activities.map(({ id }) => id);

let clients = 0;
const run = jest.fn<(query: unknown, options: unknown) => Promise<unknown>>();
const newZero = (workspaceId = 'w1') =>
  ({ clientID: `client-${(clients += 1)}`, context: { workspaceId }, run }) as never;

beforeEach(() => {
  mockStorage.clear();
  run.mockReset();
});

it('removes what the server deleted, once per session', async () => {
  save('all', row('kept'), row('deleted'));
  run.mockResolvedValue([row('kept')]);
  const zero = newZero();
  await forgetDeletedActivities(zero, 'u1', 'w1');
  await forgetDeletedActivities(zero, 'u1', 'w1');

  expect(run).toHaveBeenCalledTimes(1);
  expect(run.mock.calls[0]?.[1]).toEqual({ type: 'complete' });
  expect(savedIds('all')).toEqual(['kept']);
  const isForgotten = mockForgetRows.mock.calls[0]?.[0] as (row: object) => boolean;
  expect(isForgotten({ id: 'deleted' })).toBe(true);
  expect(isForgotten({ id: 'kept' })).toBe(false);
});

it('keeps a row a push has just brought, and rows older than a full page', async () => {
  save('all', row('pushed', 1_000), row('old', 9 * HOUR_MS));
  run.mockResolvedValue(Array.from({ length: 20 }, (_, index) => row(`p${index}`)));
  await forgetDeletedActivities(newZero(), 'u1', 'w1');
  expect(savedIds('all')).toEqual(['pushed', 'old']);
  expect(mockForgetRows).not.toHaveBeenCalled();
});

it('only updates its own list when a row was reclassified', async () => {
  const fyi = { classification: 'FYI' };
  save('fyi', row('moved', HOUR_MS, fyi), row('kept', HOUR_MS, fyi));
  run.mockResolvedValue([row('kept')]);
  await forgetDeletedActivities(newZero(), 'u1', 'w1');
  expect(savedIds('fyi')).toEqual(['kept']);
  expect(mockForgetRows).not.toHaveBeenCalled();
});

it('keeps rows of another list that a saved list also holds', async () => {
  const mention = row('mention', HOUR_MS, { actorAction: 'mentioned_user' });
  save('replies', row('reply'), mention);
  run.mockResolvedValue([row('reply')]);
  await forgetDeletedActivities(newZero(), 'u1', 'w1');
  expect(savedIds('replies')).toEqual(['reply', 'mention']);
  expect(mockForgetRows).not.toHaveBeenCalled();
});

it('asks nothing without a saved list, or for another workspace', async () => {
  await forgetDeletedActivities(newZero(), 'u1', 'w1');
  save('all', row('a'));
  await forgetDeletedActivities(newZero('w2'), 'u1', 'w1');
  expect(run).not.toHaveBeenCalled();
});
