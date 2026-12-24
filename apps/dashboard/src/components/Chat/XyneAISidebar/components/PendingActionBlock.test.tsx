import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const people: Record<string, unknown> = {
  'su-2': { id: 'su-2', name: 'Mallory', email: 'mallory@example.test' },
};
const channels: Record<string, unknown> = {
  'ch-1': { id: 'ch-1', name: 'standup', scopeType: 'DEFAULT' },
};
vi.mock('../../../../hooks/useUsers', () => ({ useUser: (id: string) => people[id] }));
vi.mock('../../../../hooks/useChannels', () => ({ useChannel: (id: string) => channels[id] }));
vi.mock('../../../../hooks/useChannelDisplayName', () => ({
  useChannelDisplayName: (channel?: { name: string }) => ({ displayName: channel?.name ?? '' }),
}));
vi.mock('../../../../hooks/useAuth', () => ({ useAuthContextValues: () => ({ userID: 'su-1' }) }));
vi.mock('../../../../utils/userDisplayName', () => ({
  getUserDisplayName: (user: { name: string }) => user.name,
}));
vi.mock('../../ChatDirectory/ChatDirectory.utils', () => ({ isDMChannel: () => false }));

import { PendingActionBlock } from './PendingActionBlock';

const html = (tool: string, params: Record<string, unknown>) =>
  renderToStaticMarkup(
    <PendingActionBlock
      actions={[
        { serverType: 'xyne-spaces-app-tools', tool, params, userId: 'u-1', signature: 's' },
      ]}
      messageId='m-1'
      sessionId='s-1'
    />,
  );
const recipient = (params: Record<string, unknown>) =>
  /data-testid="bot-send-recipient">To: <span[^>]*>([^<]*)</.exec(
    html('apps-send-message', params),
  )?.[1];

describe("the card for the agent's own message", () => {
  it('names who gets it, by the target the send uses', () => {
    const all = { conversationId: 'cv-1', channelId: 'ch-1' };
    expect(recipient({ ...all, targetUserId: 'su-2' })).toBe('Mallory (mallory@example.test)');
    expect(recipient({ ...all, targetChannelId: 'ch-1' })).toBe('#standup');
    expect(recipient(all)).toBe('another thread');
    expect(recipient({ channelId: 'ch-1' })).toBe('#standup');
    // Spaces takes a person's id as a channel too: their DM with the bot.
    expect(recipient({ channelId: 'su-2' })).toBe('Mallory (mallory@example.test)');
  });

  it("says so when it can't name them", () => {
    expect(recipient({ targetUserId: 'su-9' })).toContain('a person who isn');
    expect(recipient({ channelId: 'ch-9' })).toContain('a channel you can');
  });

  it('adds nothing to other cards', () => {
    expect(html('create_issue', { targetUserId: 'su-2' })).not.toContain('bot-send-recipient');
  });
});
