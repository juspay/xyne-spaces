export interface ConversationAccessFacts {
  isParticipant: boolean;
  channel: { visibility: string; workspaceId: string | null } | null;
  user: { workspaceId: string | null; role: string } | null;
}

export function canAccessConversation(facts: ConversationAccessFacts): boolean {
  if (facts.isParticipant) return true;
  const { channel, user } = facts;
  if (channel?.visibility !== 'PUBLIC' || !user?.workspaceId) return false;
  if (user.role === 'GUEST') return false;
  return user.workspaceId === channel.workspaceId;
}
