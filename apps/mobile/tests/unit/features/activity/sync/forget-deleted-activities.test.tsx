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
  lotusStorage: { remove: (key: string) => mockStorage.delete(key) },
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
  mockForgetRows.mockReset();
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

const fullPage = (ageMs: number, name: string): object[] =>
  Array.from({ length: 20 }, (_, index) => row(`${name}${index}`, ageMs));

it('keeps a row a push has just brought', async () => {
  save('all', row('pushed', 1_000), row('a'));
  run.mockResolvedValue([row('a')]);
  await forgetDeletedActivities(newZero(), 'u1', 'w1');
  expect(savedIds('all')).toEqual(['pushed', 'a']);
  expect(mockForgetRows).not.toHaveBeenCalled();
});

it('asks for the page of the older rows when newer ones fill the first page', async () => {
  const deleted = row('deleted', 8 * HOUR_MS);
  const kept = row('kept', 9 * HOUR_MS);
  const lifted = row('lifted', 8 * HOUR_MS);
  const oldest = row('oldest', 30 * HOUR_MS);
  save('all', deleted, lifted, kept, oldest);
  run
    .mockResolvedValueOnce([row('lifted'), ...fullPage(2 * HOUR_MS, 'new')])
    .mockResolvedValueOnce([kept, ...fullPage(10 * HOUR_MS, 'unsaved')])
    .mockResolvedValueOnce([oldest]);
  await forgetDeletedActivities(newZero(), 'u1', 'w1');

  expect(run.mock.calls.map(([query]) => (query as { start: unknown }).start)).toEqual([
    null,
    { id: '', updatedAt: deleted.updatedAt + 1 },
    { id: '', updatedAt: oldest.updatedAt + 1 },
  ]);
  expect(savedIds('all')).toEqual(['lifted', 'kept', 'oldest']);
  const isForgotten = mockForgetRows.mock.calls.at(-1)?.[0] as (row: object) => boolean;
  expect(isForgotten(deleted)).toBe(true);
  // A reply lifts a row to the top; the same id with a newer time is not the deleted one.
  expect(isForgotten({ ...deleted, updatedAt: Date.now() })).toBe(false);
  expect(isForgotten({ updatedAt: 1 })).toBe(false);
});

it('stops when many rows share one moment', async () => {
  const same = fullPage(5 * HOUR_MS, 'same').map(item => ({ ...item, updatedAt: 1_000 }));
  save('all', { ...row('tied'), updatedAt: 1_000 }, { ...row('older'), updatedAt: 900 });
  run.mockResolvedValueOnce(same).mockResolvedValueOnce([]);
  await forgetDeletedActivities(newZero(), 'u1', 'w1');
  expect(run).toHaveBeenCalledTimes(2);
  expect(savedIds('all')).toEqual(['tied']);
});

it('only updates its own list when a row was reclassified', async () => {
  const fyi = { classification: 'FYI' };
  save('fyi', row('moved', HOUR_MS, fyi), row('kept', HOUR_MS, fyi));
  run.mockResolvedValue([row('kept')]);
  await forgetDeletedActivities(newZero(), 'u1', 'w1');
  expect(savedIds('fyi')).toEqual(['kept']);
  expect(mockForgetRows).not.toHaveBeenCalled();
});

it('keeps the newer copy of a row that got a reply during the check', async () => {
  save('fyi', row('lifted', HOUR_MS, { classification: 'FYI' }));
  run.mockImplementation(() => {
    save('fyi', row('lifted', 0, { classification: 'FYI' }));
    return Promise.resolve([]);
  });
  await forgetDeletedActivities(newZero(), 'u1', 'w1');
  expect(savedIds('fyi')).toEqual(['lifted']);
});

it('keeps rows of another list that a saved list also holds', async () => {
  const mention = row('mention', HOUR_MS, { actorAction: 'mentioned_user' });
  save('replies', row('reply'), mention);
  run.mockResolvedValue([row('reply')]);
  await forgetDeletedActivities(newZero(), 'u1', 'w1');
  expect(savedIds('replies')).toEqual(['reply', 'mention']);
  expect(mockForgetRows).not.toHaveBeenCalled();
});

it('erases a list too old to be shown', async () => {
  save('replies', row('a'));
  const key = [...mockStorage.keys()][0] ?? '';
  const saved = JSON.parse(mockStorage.get(key) ?? '{}') as object;
  mockStorage.set(key, JSON.stringify({ ...saved, savedAt: Date.now() - 8 * 24 * HOUR_MS }));
  await forgetDeletedActivities(newZero(), 'u1', 'w1');
  expect(run).not.toHaveBeenCalled();
  expect(mockStorage.size).toBe(0);
});

it('asks nothing without a saved list, or for another workspace', async () => {
  await forgetDeletedActivities(newZero(), 'u1', 'w1');
  save('all', row('a'));
  await forgetDeletedActivities(newZero('w2'), 'u1', 'w1');
  expect(run).not.toHaveBeenCalled();
});
