import type { ConversationItem } from '../conversation-composer.types';
import { parseInitialMessageMdCached } from '@/src/features/chat/v2/paint/initialMessageCache';

export const getConversationReactionsMd = (
  conversation: ConversationItem | null | undefined,
): string | null => {
  const summaryReactionsMd = parseInitialMessageMdCached(
    conversation?.initial_message_md,
  )?.reactions_md;
  if (typeof summaryReactionsMd === 'string') return summaryReactionsMd;

  const reactionsMd =
    conversation && typeof conversation === 'object'
      ? (conversation as Record<string, unknown>)['reactions_md']
      : null;
  return typeof reactionsMd === 'string' ? reactionsMd : null;
};
