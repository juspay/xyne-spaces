import { beforeEach, expect, it, jest } from '@jest/globals';

type Chats = { channelConversations: object; threadConversations: object };

const mockForget = jest.fn();
let mockContext: Chats;
let mockGeneration: number;
let mockListener: (snapshot: { context: Chats }) => void;

jest.mock('@xyne/shared', () => ({ AttachmentEntityType: { CHAT: 'CHAT' } }));
jest.mock('@/src/features/chat/v2/media/mediaPreviewCache', () => ({
  forgetAttachmentFiles: (id: string) => mockForget(id),
}));
jest.mock('@/src/machines/queryCacheMachine', () => ({
  queryCacheActor: {
    getSnapshot: () => ({ context: mockContext }),
    subscribe: (listener: typeof mockListener) => {
      mockListener = listener;
      return { unsubscribe: () => undefined };
    },
  },
}));
jest.mock('@/src/services/authSessionLifecycle', () => ({
  getAuthSessionGeneration: () => mockGeneration,
}));
jest.mock('@/src/zero/queries', () => ({
  queries: {
    attachmentsByInitialMessage: (args: { initialMessageId: string }) => args.initialMessageId,
  },
}));

import { watchDeletedPictures } from '@/src/services/deletedPictureWatch';

const run = jest.fn<(messageId: string) => Promise<unknown>>();
const picture = (id: string, entityId: string) => ({ id, entityId, entityType: 'CHAT' });
const row = (messageId: string, ...pictures: string[]) => ({
  initialMessageAttachments: pictures.map(id => picture(id, messageId)),
});
const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));
const show = async (channel: object[], replies: object[] = []): Promise<void> => {
  mockListener({
    context: {
      channelConversations: { c: channel },
      threadConversations: { t: { messages: replies } },
    },
  });
  await settle();
};
const all = [row('a', 'pic-a'), row('b', 'pic-b'), row('c', 'pic-c')];

beforeEach(async () => {
  mockGeneration = 1;
  mockContext = { channelConversations: {}, threadConversations: {} };
  run.mockReset().mockResolvedValue([]);
  watchDeletedPictures({ run } as never);
  await show(all);
});

it('deletes the pictures of a deleted message', async () => {
  await show(all.slice(0, 2));
  expect(run.mock.calls.map(([id]) => id)).toEqual(['c']);
  expect(mockForget.mock.calls.map(([id]) => id)).toEqual(['pic-c']);
});

it('deletes a picture taken out of a message that stays', async () => {
  const taken = { ...picture('pic-b', 'b'), isDeleted: true };
  run.mockResolvedValue([taken]);
  await show([row('a', 'pic-a'), { initialMessageAttachments: [taken] }, row('c', 'pic-c')]);
  expect(mockForget.mock.calls.map(([id]) => id)).toEqual(['pic-b']);
});

it('deletes the picture of a deleted reply', async () => {
  const [first, second] = ['m1', 'm2'].map(id => ({ attachments: [picture(`pic-${id}`, id)] }));
  await show(all, [first!, second!]);
  await show(all, [first!]);
  expect(mockForget.mock.calls.map(([id]) => id)).toEqual(['pic-m2']);
});

it.each<[string, () => void]>([
  ['the server still has', () => run.mockImplementation(async id => [picture(`pic-${id}`, id)])],
  ['offline', () => run.mockReturnValue(new Promise(() => {}))],
  ['when the check fails', () => run.mockRejectedValue(new Error('failed'))],
])('keeps the pictures %s', async (_name, answer) => {
  answer();
  await show([]);
  expect(run).toHaveBeenCalled();
  expect(mockForget).not.toHaveBeenCalled();
});

it('asks nothing when no picture left the chat, or it belongs to something else', async () => {
  const ticket = { initialMessageAttachments: [{ ...picture('x', 'd'), entityType: 'TICKET' }] };
  await show([...all, ticket, {}], [{}]);
  await show(all);
  expect(run).not.toHaveBeenCalled();
});

it('deletes nothing once the session changed', async () => {
  let answer = (_value: unknown): void => undefined;
  run.mockReturnValue(new Promise(resolve => (answer = resolve)));
  await show(all.slice(0, 2));
  mockGeneration = 2;
  answer([]);
  await settle();
  expect(mockForget).not.toHaveBeenCalled();
});
