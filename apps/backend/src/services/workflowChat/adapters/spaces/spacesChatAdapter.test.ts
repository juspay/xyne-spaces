import { findRunThread, spacesChatAdapter } from './spacesChatAdapter';

const mockMembers: Record<string, string[]> = { ch_private: ['member'], ch_other: ['member'] };
let mockRun: { workspaceId: string; context: string } | null;
let mockStarter: string | undefined;
const mockPosted = 'run,REPLY_ON_MESSAGE,own';

jest.mock('@xyne/shared', () => ({ MessageType: { USER: 'USER', BOT: 'BOT' } }));
jest.mock('@/automations/steps/automations-bot', () => ({ getAutomationsBotUserId: async () => 'bot' }));
jest.mock('@/apps/core/conversationUtils', () => ({
  findOrCreateConversation: jest.fn(),
  updateConversation: jest.fn(async (messageId: string) => ({ messageId })),
}));
jest.mock('@/utils/contentUtils', () => ({ flowMessageContent: () => '<div></div>' }));
jest.mock('@/utils/htmlEscape', () => ({ escapeHtml: (text: string) => text }));
jest.mock('@/sdlc/entityLinkService', () => ({ fileDiscussion: jest.fn() }));
jest.mock('./cards', () => ({ WORKFLOW_APP_ID: 'workflow', workflowCard: () => ({}) }));
jest.mock('./spacesFiles', () => ({ copyForMessage: jest.fn() }));
jest.mock('../../core/types', () => ({ chatInputSchema: { safeParse: (chat: unknown) => ({ data: chat }) } }));
jest.mock('@/database/client', () => ({ db: {} }));
jest.mock('@/workflowsV2/runtime', () => ({
  persistence: { startedBy: async () => mockStarter, postedMessage: async (...of: string[]) => of.join() === mockPosted },
}));
jest.mock('@/database/repositories', () => ({
  repositories: {
    workflowExecutions: { findById: async () => mockRun },
    conversations: { findByIdAndWorkspace: async () => ({ channelId: 'ch_private' }) },
    messages: { findById: async (messageId: string) => ({ messageId, conversationId: 'thread' }) },
  },
}));
jest.mock('@/utils/channelMembership', () => ({
  assertChannelMembershipOf: async (user: { id: string }, channelId: string) =>
    mockMembers[channelId]?.includes(user.id) ? { ok: true } : { ok: false, error: 'Not a member' },
}));

const startedIn = (channelId: string, by?: string): void => {
  const chat = { channelId, conversationId: 'thread', frontendUrl: 'https://spaces' };
  mockRun = { workspaceId: 'ws', context: JSON.stringify({ trigger: { chat } }) };
  mockStarter = by;
};

describe('findRunThread', () => {
  it('gives the thread of a run its starter may post in', async () => {
    startedIn('ch_private', 'member');
    expect(await findRunThread('run')).toMatchObject({ conversationId: 'thread', workspaceId: 'ws' });
  });

  it.each([
    ['is not in the channel', 'ch_private', 'outsider'],
    ['named another channel than the thread is in', 'ch_other', 'member'],
    ['is not a person', 'ch_private', undefined],
  ])('gives none when the starter %s', async (_why, channelId, by) => {
    startedIn(channelId, by);
    expect(await findRunThread('run')).toBeNull();
  });
});

describe('postWorkflowCard', () => {
  const replace = (messageId: string) =>
    spacesChatAdapter.postWorkflowCard(
      { executionId: 'run', stepName: 'reply', stepType: 'REPLY_ON_MESSAGE' },
      'thread',
      {} as never,
      undefined,
      messageId
    );

  beforeEach(() => startedIn('ch_private', 'member'));

  it('replaces a card the run posted', async () => {
    expect(await replace('own')).toEqual({ messageId: 'own' });
  });

  it("refuses another run's message", async () => {
    await expect(replace('other')).rejects.toThrow('not a card this run posted');
  });
});
