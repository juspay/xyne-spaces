import type { ChannelRef, ConversationRef, ThreadRef } from '@xyne/shared/messages';

import type { OpenIntent } from '../intent/openIntent.types';
import { firstParam } from '../intent/openIntentSchema';

/**
 * The singular chat route reuses a mounted screen for another open of the same chat, so an
 * unread open carries its attempt id: a new one starts over (its landing and rows differ from
 * what is mounted). Re-anchors keep the attempt id and stay in place.
 */
export const surfaceRemountKey = (intent: OpenIntent): string => {
  const attempt =
    intent.hint.unreadBoundaryAt === undefined ? '' : firstParam(intent.raw['chatOpenAttemptId']);
  return attempt ? `${intent.intentKey}#${attempt}` : intent.intentKey;
};

/**
 * A reused screen gets another link to a place in the chat it shows (a notification for a new
 * message, a second reply in the thread): the hint's landing fields say so, nothing else does.
 */
export const landingHintKey = (intent: OpenIntent): string =>
  [intent.hint.messageId, intent.hint.conversationId, intent.hint.createdAt].join('|');

export const conversationRefFor = (intent: OpenIntent): ConversationRef => {
  if (intent.surface.kind === 'channel') {
    const ref: ChannelRef = {
      kind: 'channel',
      channelId: intent.surface.channelId,
      isMember: true,
    };
    return ref;
  }
  const ref: ThreadRef = {
    kind: 'thread',
    channelId: intent.surface.channelId,
    conversationId: intent.surface.threadId,
    isMember: true,
  };
  return ref;
};
