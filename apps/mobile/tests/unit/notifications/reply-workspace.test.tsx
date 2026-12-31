/** A reply typed on a notification names its workspace, so a closed app can encrypt it. */
import { beforeEach, expect, it, jest } from '@jest/globals';

const mockSendReply = jest.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve());

jest.mock('react-native-notify-kit', () => ({
  __esModule: true,
  default: {
    getDisplayedNotifications: () => Promise.resolve([]),
    cancelNotification: () => Promise.resolve(),
  },
  EventType: { DISMISSED: 0, PRESS: 1, ACTION_PRESS: 2 },
}));
jest.mock('@/src/notifications/backend/chatActionsApi', () => ({
  sendReply: (...args: unknown[]) => mockSendReply(...args),
  markAsRead: jest.fn(),
}));
jest.mock('@/src/notifications/sos', () => ({ handleSosTrayEvent: () => Promise.resolve(false) }));
jest.mock('@/src/notifications/tapNavigation', () => ({}));
jest.mock('@/src/notifications/display/presentNotification', () => ({}));
jest.mock('@/src/notifications/message/messageStore', () => ({ clearMessageGroup: jest.fn() }));
jest.mock('@/src/utils/logger', () => ({ Event: {}, logger: { warn: jest.fn() } }));

import { ACTION_REPLY } from '@/src/notifications/config';
import { handleTrayEvent } from '@/src/notifications/events/trayEvents';

const reply = (data: Record<string, string>) =>
  handleTrayEvent({
    type: 2,
    detail: {
      notification: {
        id: 'n1',
        data: { type: 'DIRECT_MESSAGE', channelId: 'c1', messageId: 'm1', ...data },
      },
      pressAction: { id: ACTION_REPLY },
      input: 'hello',
    },
  } as never);

beforeEach(() => {
  mockSendReply.mockClear();
});

it.each([
  ['the push itself', { workspaceId: 'ws1', actionUrl: '/ws2/chat/dm/c1' }, 'ws1'],
  ['its address', { actionUrl: '/ws1/chat/dm/c1#origin=a&messageId=m1' }, 'ws1'],
  ['nothing, for an address without one', { actionUrl: '/chat/dir/c1' }, undefined],
])('takes the workspace from %s', async (_name, data, workspaceId) => {
  await reply(data as Record<string, string>);
  expect(mockSendReply.mock.calls.map(args => args[2])).toEqual([workspaceId]);
});
