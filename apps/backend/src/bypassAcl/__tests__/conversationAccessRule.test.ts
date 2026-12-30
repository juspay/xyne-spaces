import { canAccessConversation } from '../conversationAccessRule';

const publicChannel = { visibility: 'PUBLIC', workspaceId: 'ws-1' };
const privateChannel = { visibility: 'PRIVATE', workspaceId: 'ws-1' };
const member = { workspaceId: 'ws-1', role: 'MEMBER' };
const guest = { workspaceId: 'ws-1', role: 'GUEST' };

describe('canAccessConversation', () => {
  it('admits a participant of the channel, guests included', () => {
    expect(
      canAccessConversation({ isParticipant: true, channel: privateChannel, user: guest })
    ).toBe(true);
  });

  it('admits a workspace member to a public channel they have not joined', () => {
    expect(
      canAccessConversation({ isParticipant: false, channel: publicChannel, user: member })
    ).toBe(true);
  });

  it('refuses a guest who is not in the public channel', () => {
    expect(
      canAccessConversation({ isParticipant: false, channel: publicChannel, user: guest })
    ).toBe(false);
  });

  it('refuses a non-participant of a private channel', () => {
    expect(
      canAccessConversation({ isParticipant: false, channel: privateChannel, user: member })
    ).toBe(false);
  });

  it('refuses a member of another workspace', () => {
    expect(
      canAccessConversation({
        isParticipant: false,
        channel: publicChannel,
        user: { workspaceId: 'ws-2', role: 'MEMBER' },
      })
    ).toBe(false);
  });

  it('refuses when the channel or user is missing, or the user has no workspace', () => {
    expect(canAccessConversation({ isParticipant: false, channel: null, user: member })).toBe(
      false
    );
    expect(
      canAccessConversation({ isParticipant: false, channel: publicChannel, user: null })
    ).toBe(false);
    expect(
      canAccessConversation({
        isParticipant: false,
        channel: { visibility: 'PUBLIC', workspaceId: null },
        user: { workspaceId: null, role: 'MEMBER' },
      })
    ).toBe(false);
  });
});
