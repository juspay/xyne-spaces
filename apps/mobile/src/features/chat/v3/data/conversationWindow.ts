import type { UseChannelMessagesResult } from '@xyne/shared/messages';

export type Conversation = UseChannelMessagesResult['messages'][number];

/** Design §5.4 — the only window shape the list consumes. */
export type ConversationWindow = {
  conversations: readonly Conversation[];
  isInitialLoadComplete: boolean;
  hasReachedStart: boolean;
  initialLoadError: string | null;
  loadOlder: () => void;
  loadNewer: () => void;
  retry: () => void;
};

const NOOP = (): void => undefined;

export const EMPTY_WINDOW: ConversationWindow = {
  conversations: [],
  isInitialLoadComplete: false,
  hasReachedStart: false,
  initialLoadError: null,
  loadOlder: NOOP,
  loadNewer: NOOP,
  retry: NOOP,
};
