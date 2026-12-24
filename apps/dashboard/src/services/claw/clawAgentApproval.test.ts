import { expect, it, vi } from 'vitest';
import { agentRunApproval } from './clawAgentApproval';
import { signedCardRun } from '../flowActionService';

vi.mock('@xyne/shared', () => ({ ChannelScopeType: { DM: 'dm' } }));
vi.mock('../clients/apiClient', () => ({ apiInstance: {} }));
vi.mock('./clawRequest', () => ({ clawRequest: vi.fn() }));
vi.mock('../../utils/logger', () => ({ logger: { warn: vi.fn() }, Event: {} }));
vi.mock('../../zero/queries', () => ({
  queries: {
    getChannelById: () => 'channel',
    channelAppParticipants: () => 'participants',
    getAgentInstalls: ({ userIds }: { userIds: string[] }) => userIds,
  },
}));
const sign = vi.hoisted(() => vi.fn(() => Promise.resolve('signed')));
vi.mock('../../../../../packages/xyne-claw-shared/browser/device', () => ({
  currentDevice: () => Promise.resolve({}),
  messageRunSignature: sign,
}));

it('signs the app ids of mentioned agents and the DM participant once each', async () => {
  const run = vi
    .fn()
    .mockResolvedValueOnce({ scopeType: 'dm' })
    .mockResolvedValueOnce([{ userId: 'bot-b' }])
    .mockResolvedValueOnce([{ appId: 'app-a' }, { appId: 'app-b' }]);
  const zero = { run } as unknown as Parameters<typeof agentRunApproval>[0];
  const html = '<span data-user-id="bot-a"></span>'.repeat(2);
  await agentRunApproval(zero, { channelId: 'dm', conversationId: 'conv', messageId: 'msg', html });
  expect(run).toHaveBeenLastCalledWith(['bot-a', 'bot-b'], { type: 'complete' });
  expect(sign).toHaveBeenCalledWith('conv', 'msg', ['app-a', 'app-b']);
});

it('signs the proposed agent for an agent call and the card agent for a continuation', () => {
  const click = (data: Record<string, string>, action: string) =>
    signedCardRun({ data } as Parameters<typeof signedCardRun>[0], action, 'conv', 'msg');
  expect(
    click(
      { actionType: 'agent-call', targetAgentSlug: 'target', spacesAppId: 'proposer' },
      'agent-call-run',
    )?.agent,
  ).toBe('target');
  expect(click({ actionType: 'write', agentSlug: 'helper' }, 'approve-continue')?.agent).toBe(
    'helper',
  );
});
