import { beforeEach, expect, it, jest } from '@jest/globals';

type SavedChat = { kind: 'channel' | 'thread'; id: string; channelId: string | undefined };

const mockForgetChannel = jest.fn();
const mockForgetThread = jest.fn();
let mockSaved: SavedChat[];
let mockGeneration: number;

jest.mock('expo-image', () => ({ Image: {} }));
jest.mock('@/src/features/chat/v2/media/mediaPreviewCache', () => ({}));
jest.mock('@/src/hooks/useMtlsAttachmentFile', () => ({}));
jest.mock('@/src/services/localStorage', () => ({}));
jest.mock('@/src/machines/queryCacheMachine', () => ({
  listSavedChats: () => Promise.resolve(mockSaved),
  forgetSavedChannel: (id: string) => mockForgetChannel(id),
  forgetSavedThread: (id: string) => mockForgetThread(id),
}));
jest.mock('@/src/services/authSessionLifecycle', () => ({
  getAuthSessionGeneration: () => mockGeneration,
}));
jest.mock('@/src/zero/queries', () => ({
  queries: { getChannelById: ({ channelId }: { channelId: string }) => channelId },
}));

import { forgetUnreadableChats } from '@/src/services/channelAccessWatch';

let clients = 0;
const run = jest.fn<(channelId: string, options: unknown) => Promise<unknown>>();
const newZero = () => ({ clientID: `client-${(clients += 1)}`, run }) as never;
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
  void forgetUnreadableChats(newZero(), ['mine'], false);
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

it.each<[string, () => void]>([
  ['a closed DM or a public channel', () => run.mockResolvedValue({ id: 'other' })],
  ['a channel that arrives late', () => run.mockResolvedValueOnce(undefined).mockResolvedValue({})],
  ['a failed check', () => run.mockRejectedValue(new Error('failed'))],
  ['a check with no answer, such as offline', () => run.mockReturnValue(new Promise(() => {}))],
])('keeps %s', async (_name, answer) => {
  answer();
  void forgetUnreadableChats(newZero(), ['mine'], true);
  await settle();
  expect(run).toHaveBeenCalled();
  expect(mockForgetChannel).not.toHaveBeenCalled();
  expect(mockForgetThread).not.toHaveBeenCalled();
});

it('deletes nothing when the session changed during the check', async () => {
  run.mockResolvedValue(undefined);
  void forgetUnreadableChats(newZero(), ['mine'], false);
  await jest.advanceTimersByTimeAsync(1_000);
  mockGeneration = 2;
  await settle();
  expect(mockForgetChannel).not.toHaveBeenCalled();
});

it('looks once per session, and again when a channel is lost', async () => {
  run.mockResolvedValue({});
  const zero = newZero();
  await forgetUnreadableChats(zero, ['mine'], false);
  await forgetUnreadableChats(zero, ['mine'], false);
  expect(run).toHaveBeenCalledTimes(1);
  await forgetUnreadableChats(zero, ['mine'], true);
  expect(run).toHaveBeenCalledTimes(2);
});
