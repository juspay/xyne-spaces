const postAsUser = jest.fn();
const openDm = jest.fn();
const reactAs = jest.fn();
const conversationOf = jest.fn();
jest.mock('@xyne/shared', () => jest.requireActual('@xyne/shared/utils/mentionShorthand'));
jest.mock('@/apps/controllers/chatController', () => ({ ChatController: class { postAsUser = postAsUser; } }));
jest.mock('@/bots/unified/services/unified-dm-service', () => ({ unifiedDMService: { getOrCreateDirectMessage: openDm } }));
jest.mock('@/bypassAcl/apiRouteServices', () => ({ reactAsNamedUser: reactAs }));
jest.mock('@/database/repositories/messageRepository', () => ({
  MessageRepository: class { getConversationIdByMessageId = conversationOf; },
}));
jest.mock('@/framework/api', () => ({
  ContractError: class extends Error {
    constructor(readonly status: number, readonly body: { error: string }) { super(body.error); }
  },
}));
jest.mock('@/utils/logger', () => ({ logger: { warn: jest.fn() } }));

import type { TwinReplyDraft } from './twinReplyDraft';
import { deliverTwinReply } from './twinReplyDelivery';

const draft = (over: Partial<TwinReplyDraft> = {}): TwinReplyDraft => ({
  conversationId: 'conv', ownerUserId: 'owner', mentionedUserId: 'owner', channelId: 'chan', workspaceId: 'ws',
  sessionId: 's', createdAt: 0, action: 'reply', message: ' hello ', destinationKind: 'origin_thread',
  sourceMessageId: 'msg', emoji: '👍', senderId: 'sender', ...over,
});

beforeEach(() => {
  jest.resetAllMocks();
  conversationOf.mockResolvedValue('conv');
  openDm.mockResolvedValue('dm');
});

it.each([
  [{}, { channelId: 'chan', conversationId: 'conv' }],
  [{ destinationKind: 'unknown' }, { channelId: 'chan', conversationId: 'conv' }],
  [{ destinationKind: 'origin_channel' }, { channelId: 'chan' }],
  [{ destinationKind: 'channel', destinationChannelId: 'other' }, { channelId: 'other' }],
  [{ destinationKind: 'thread', destinationChannelId: 'other', destinationConversationId: 'oc' }, { channelId: 'other', conversationId: 'oc' }],
  [{ destinationKind: 'thread', destinationChannelId: 'other' }, { channelId: 'chan', conversationId: 'conv' }],
  [{ destinationKind: 'dm_sender' }, { channelId: 'dm' }],
])('posts %o as the owner', async (over, target) => {
  expect(await deliverTwinReply(draft(over), 'owner')).toEqual(target);
  expect(postAsUser).toHaveBeenCalledWith('owner', { ...target, markdownText: 'hello', metadata: { contentFormat: 'markdown' } });
  expect(reactAs).not.toHaveBeenCalled();
});

it('opens the DM between the owner and the chosen person', async () => {
  await deliverTwinReply(draft({ destinationKind: 'dm', destinationUserId: 'friend' }), 'owner');
  expect(openDm).toHaveBeenCalledWith('owner', 'friend', 'ws');
  await expect(deliverTwinReply(draft({ destinationKind: 'dm' }), 'owner')).rejects.toThrow("Couldn't resolve who to DM");
});

it("sends the owner's edit, with its mentions expanded", async () => {
  await deliverTwinReply(draft(), 'owner', 'hi @Ada[user-ada-1]');
  expect(postAsUser.mock.calls[0][1].markdownText).toContain('data-user-id="user-ada-1"');
});

it('reacts only to a message the owner can read', async () => {
  expect(await deliverTwinReply(draft({ action: 'react' }), 'owner')).toBeUndefined();
  expect(reactAs).toHaveBeenCalledWith('owner', 'msg', '👍');
  expect(postAsUser).not.toHaveBeenCalled();

  reactAs.mockClear();
  conversationOf.mockResolvedValue(null);
  await expect(deliverTwinReply(draft({ action: 'react' }), 'owner')).rejects.toThrow('Message not found');
  expect(reactAs).not.toHaveBeenCalled();
});

it('still replies when the reaction fails, and fails when the reply does', async () => {
  reactAs.mockRejectedValue(new Error('no'));
  await deliverTwinReply(draft({ action: 'react_and_reply' }), 'owner');
  expect(postAsUser).toHaveBeenCalledTimes(1);
  postAsUser.mockRejectedValue(new Error('refused'));
  await expect(deliverTwinReply(draft(), 'owner')).rejects.toThrow('refused');
});
