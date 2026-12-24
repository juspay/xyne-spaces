/**
 * Which app events carry the sender's Claw user token (messages-handler.ts handlleMessageAppEvents):
 * a person's mention of an agent or direct message to one, and only the agent's copy of it.
 */
const mockSend = jest.fn(async (_event: unknown, _userIds: string[]) => undefined);
const mockUsers: Record<string, { orgMemberId: string | null; workspaceId: string; userType: string }> = {
  person: { orgMemberId: 'member-1', workspaceId: 'ws-1', userType: 'USER' },
  'other-agent': { orgMemberId: 'member-2', workspaceId: 'ws-1', userType: 'AGENT' },
};

jest.mock('@/database/client', () => ({
  db: {
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => mockUsers[where.id] ?? null,
      findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.filter(id => id.startsWith('agent')).map(id => ({ id })),
    },
  },
  DatabaseClient: { getInstance: () => ({}) },
}));
jest.mock('@/apps/core/eventSubscriptionUtils', () => ({ handleEventSubscriptionsForUsers: mockSend }));
jest.mock('@/services/clawUserToken', () => ({
  clawUserTokensEnabled: () => true,
  mintClawUserToken: (claims: { sub: string; workspaceId: string; memberId: string }) =>
    `token:${claims.sub}:${claims.workspaceId}:${claims.memberId}`,
}));
jest.mock('@xyne/shared', () => ({ UserType: { USER: 'USER', APP: 'APP', AGENT: 'AGENT', BOT: 'BOT' } }));
// The rest of what the handler imports, which these events don't use.
jest.mock('@xyne/transform', () => ({}));
jest.mock('@/automations/triggers/message-received.trigger', () => ({}));
jest.mock('@/bypassAcl/channelsDeskServices', () => ({}));
jest.mock('@/database/repositories', () => ({}));
jest.mock('@/services/activityTrackingService', () => ({}));
jest.mock('@/services/bots', () => ({}));
jest.mock('@/services/fileProcessor', () => ({}));
jest.mock('@/services/linkPreviewService', () => ({}));
jest.mock('@/services/notificationFilterService', () => ({}));
jest.mock('@/services/notificationService', () => ({}));
jest.mock('@/utils/mentionUtils', () => ({}));
jest.mock('@/utils/notificationHelper', () => ({}));

import { AppEventType } from '@/apps/types';
import { MessagesSideEffectHandler } from '../messages-handler';

type Send = (eventType: AppEventType, payload: object, userIds: string[]) => Promise<void>;

async function sent(eventType: AppEventType, userId: string): Promise<Record<string, string | undefined>> {
  mockSend.mockClear();
  const handler = new MessagesSideEffectHandler({ workspaceId: 'ws-1' } as never);
  const send = (handler as unknown as { handlleMessageAppEvents: Send }).handlleMessageAppEvents.bind(handler);
  await send(eventType, { userId, conversationId: 'c-1', messageId: 'm-1', channelId: 'ch-1' }, ['agent-1', 'app-1']);
  const tokens: Record<string, string | undefined> = {};
  for (const [event, ids] of mockSend.mock.calls) {
    for (const id of ids) tokens[id] = (event as { payload: { clawUserToken?: string } }).payload.clawUserToken;
  }
  return tokens;
}

describe('the Claw user token on app events', () => {
  it.each([AppEventType.APP_MENTION, AppEventType.DM])("goes to the agent, not to other apps, on a person's %s", async eventType => {
    expect(await sent(eventType, 'person')).toEqual({ 'agent-1': 'token:person:ws-1:member-1', 'app-1': undefined });
  });

  it('goes with no other event, and with nothing another agent sends', async () => {
    const none = { 'agent-1': undefined, 'app-1': undefined };
    expect(await sent(AppEventType.USER_MENTIONED, 'person')).toEqual(none);
    expect(await sent(AppEventType.APP_MENTION, 'other-agent')).toEqual(none);
  });
});
