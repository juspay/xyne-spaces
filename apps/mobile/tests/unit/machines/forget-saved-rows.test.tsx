import { beforeEach, expect, it, jest } from '@jest/globals';

const mockSend = jest.fn();
const mockSave = jest.fn((_key: string, _entry: unknown) => Promise.resolve());
let mockDisk: Record<string, unknown> | null;
let mockCache: Map<string, unknown>;

jest.mock('@/src/services/localStorage', () => ({}));
jest.mock('@/src/utils/activeWorkspace', () => ({}));
jest.mock('@/src/services/mmkvStorageAdapter', () => ({
  mmkvStorageAdapter: {
    loadContext: () => Promise.resolve(mockDisk),
    saveContextProperty: (key: string, entry: unknown) => mockSave(key, entry),
  },
}));
jest.mock('@xyne/shared/machines', () => ({
  queryCacheActor: {
    getSnapshot: () => ({ context: { cache: mockCache } }),
    send: (event: unknown) => mockSend(event),
  },
}));

import { forgetSavedRows } from '@/src/machines/queryCacheMachine';

const DONE = { type: 'complete' };
const entry = (rows: unknown) => ({ data: [rows, DONE], accessCount: 1 });
const forgetLost = (): Promise<void> => forgetSavedRows(({ channelId }) => channelId === 'lost');

beforeEach(() => {
  mockDisk = null;
  mockCache = new Map();
});

it('removes rows from saved lists, in memory and on disk', async () => {
  const other = entry([{ id: '3' }]);
  mockCache = new Map([
    ['pins', entry([{ id: '1', channelId: 'lost' }, { id: '2' }])],
    ['other', other],
  ]);
  mockDisk = { closed: entry([{ channelId: 'lost' }]), callHistory: { calls: [] }, broken: null };
  await forgetLost();

  const pins = entry([{ id: '2' }]);
  expect(mockSend.mock.calls).toEqual([[{ type: 'HYDRATE_CACHE', cacheData: { pins, other } }]]);
  expect(Object.fromEntries(mockSave.mock.calls)).toEqual({ pins, closed: entry([]) });
});

it('empties a saved result that is one row', async () => {
  mockCache = new Map([['card', entry({ channelId: 'lost' })]]);
  await forgetLost();
  expect(mockSave.mock.calls).toEqual([['card', { data: undefined, accessCount: 1 }]]);
});

it('changes nothing when no row matches, or a result has none', async () => {
  mockCache = new Map([
    ['list', entry([{ id: '1' }])],
    ['none', entry(null)],
  ]);
  await forgetLost();
  expect(mockSend).not.toHaveBeenCalled();
  expect(mockSave).not.toHaveBeenCalled();
});
