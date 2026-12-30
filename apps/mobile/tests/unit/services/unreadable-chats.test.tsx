import { beforeEach, expect, it, jest } from '@jest/globals';

type SavedChat = { kind: 'channel' | 'thread'; id: string; channelId: string | undefined };

const mockForgetChannel = jest.fn();
const mockForgetThread = jest.fn();
const mockForgetRows = jest.fn();
const mockForgetActivities = jest.fn();
let mockSaved: SavedChat[];
let mockGeneration: number;

jest.mock('@xyne/shared', () => ({ ChannelVisibility: { PUBLIC: 'PUBLIC' } }));
jest.mock('@/src/utils/activitySnapshotCache', () => ({
  removeFromActivitySnapshots: (...args: unknown[]) => mockForgetActivities(...args),
}));
jest.mock('expo-image', () => ({ Image: {} }));
jest.mock('@/src/features/chat/v2/media/mediaPreviewCache', () => ({}));
jest.mock('@/src/hooks/useMtlsAttachmentFile', () => ({}));
jest.mock('@/src/services/localStorage', () => ({}));
jest.mock('@/src/machines/queryCacheMachine', () => ({
  listSavedChats: () => Promise.resolve(mockSaved),
  forgetSavedChannel: (id: string) => mockForgetChannel(id),
  forgetSavedThread: (id: string) => mockForgetThread(id),
  forgetSavedRows: (isForgotten: unknown) => mockForgetRows(isForgotten),
}));
jest.mock('@/src/services/authSessionLifecycle', () => ({
  getAuthSessionGeneration: () => mockGeneration,
}));
jest.mock('@/src/zero/queries', () => ({
  queries: {
    getChannelById: ({ channelId }: { channelId: string }) => channelId,
    channelLatestConversation: (args: { channelId: string; isMember: boolean }) =>
      args.isMember ? `latest-${args.channelId}` : '',
  },
}));

import { forgetUnreadableChats } from '@/src/services/channelAccessWatch';

let clients = 0;
const run = jest.fn<(channelId: string, options: unknown) => Promise<unknown>>();
const newZero = () =>
  ({
    clientID: `client-${(clients += 1)}`,
    context: { userID: 'u1', workspaceId: 'w1' },
    run,
  }) as never;
const settle = (): Promise<void> => jest.advanceTimersByTimeAsync(2_000);

beforeEach(() => {
  jest.useFakeTimers();
  mockGeneration = 1;
  mockSaved = [
    { kind: 'channel', id: 'mine', channelId: 'mine' },
    { kind: 'channel', id: 'other', channelId: 'other' },
    { kind: 'thread', id: 'thread-mine', channelId: 'mine' },
    { kind: 'thread', id: 'thread-other', channelId: 'other' },
    { kind: 'thread', id: 'thread-unknown', channelId: undefined },
  ];
  run.mockReset();
});

it('deletes a channel and its threads once the server says twice that it is not there', async () => {
  run.mockResolvedValue(undefined);
  void forgetUnreadableChats(newZero(), ['mine'], []);
  await jest.advanceTimersByTimeAsync(1_000);
  expect(mockForgetChannel).not.toHaveBeenCalled();
  await settle();
  expect(run.mock.calls).toEqual([
    ['other', { type: 'complete' }],
    ['other', { type: 'complete' }],
  ]);
  expect(mockForgetChannel.mock.calls).toEqual([['other']]);
  expect(mockForgetThread.mock.calls).toEqual([['thread-other']]);
});

it('deletes the pins and Activity of that channel, not its other rows', async () => {
  run.mockResolvedValue(undefined);
  void forgetUnreadableChats(newZero(), ['mine'], []);
  await settle();

  const isPinForgotten = mockForgetRows.mock.calls[0]?.[0] as (row: object) => boolean;
  expect(isPinForgotten({ channelId: 'other', initialMessageId: 'm' })).toBe(true);
  expect(isPinForgotten({ channelId: 'other', actorAction: 'reacted' })).toBe(true);
  expect(isPinForgotten({ channelId: 'other', ticketId: 't' })).toBe(false);
  expect(isPinForgotten({ channelId: 'mine', initialMessageId: 'm' })).toBe(false);

  const [userId, workspaceId, isRemoved] = mockForgetActivities.mock.calls[0] as [
    string,
    string,
    (row: object) => boolean,
  ];
  expect([userId, workspaceId]).toEqual(['u1', 'w1']);
  expect(isRemoved({ channelId: 'other' })).toBe(true);
  expect(isRemoved({ channelId: 'mine' })).toBe(false);
});

it('deletes a private channel an admin was removed from, which the server still returns', async () => {
  run.mockImplementation(query =>
    Promise.resolve(query === 'other' ? { visibility: 'PRIVATE' } : undefined),
  );
  void forgetUnreadableChats(newZero(), ['mine'], []);
  await settle();
  expect(mockForgetChannel.mock.calls).toEqual([['other']]);
});

it.each<[string, () => void]>([
  ['a closed DM', () => run.mockResolvedValue({ visibility: 'PRIVATE' })],
  [
    'a public channel they never joined',
    () => run.mockResolvedValueOnce({ visibility: 'PUBLIC' }).mockResolvedValue(undefined),
  ],
  ['a channel that arrives late', () => run.mockResolvedValueOnce(undefined).mockResolvedValue({})],
  ['a failed check', () => run.mockRejectedValue(new Error('failed'))],
  ['a check with no answer, such as offline', () => run.mockReturnValue(new Promise(() => {}))],
])('keeps %s', async (_name, answer) => {
  answer();
  void forgetUnreadableChats(newZero(), ['mine'], ['other']);
  await settle();
  expect(run).toHaveBeenCalled();
  expect(mockForgetChannel).not.toHaveBeenCalled();
  expect(mockForgetThread).not.toHaveBeenCalled();
});

it('also looks at a lost channel without a saved chat', async () => {
  mockSaved = [];
  run.mockResolvedValue(undefined);
  void forgetUnreadableChats(newZero(), ['mine'], ['lost']);
  await settle();
  expect(mockForgetRows).toHaveBeenCalledTimes(1);
});

it('deletes nothing when the session changed during the check', async () => {
  run.mockResolvedValue(undefined);
  void forgetUnreadableChats(newZero(), ['mine'], []);
  await jest.advanceTimersByTimeAsync(1_000);
  mockGeneration = 2;
  await settle();
  expect(mockForgetChannel).not.toHaveBeenCalled();
});

it('looks once per session, and again when a channel is lost', async () => {
  run.mockResolvedValue({ visibility: 'PUBLIC' });
  const zero = newZero();
  await forgetUnreadableChats(zero, ['mine'], []);
  await forgetUnreadableChats(zero, ['mine'], []);
  expect(run).toHaveBeenCalledTimes(1);
  await forgetUnreadableChats(zero, ['mine'], ['other']);
  expect(run).toHaveBeenCalledTimes(2);
});
