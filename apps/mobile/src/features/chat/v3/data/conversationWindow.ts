import type { UseChannelMessagesResult } from '@xyne/shared/messages';

export type Conversation = UseChannelMessagesResult['messages'][number];

/** Design §5.4 — the only window shape the list consumes. */
export type ConversationWindow = {
  conversations: readonly Conversation[];
  isInitialLoadComplete: boolean;
  /** Sync's first complete answer for the page this window opened on has reached SQLite. */
  isLive: boolean;
  hasReachedStart: boolean;
  /** The window reaches the newest stored rows (a window around an anchor or boundary may not). */
  atNewest: boolean;
  /** Re-plans the window at the newest rows. */
  showNewest: () => void;
  initialLoadError: string | null;
  /** Offline, a thread's rows cannot arrive: its composer is not held under the skeleton. */
  composesOffline?: boolean;
  loadOlder: () => void;
  loadNewer: () => void;
  retry: () => void;
};

const NOOP = (): void => undefined;

export const EMPTY_WINDOW: ConversationWindow = {
  conversations: [],
  isInitialLoadComplete: false,
  isLive: false,
  hasReachedStart: false,
  atNewest: true,
  showNewest: NOOP,
  initialLoadError: null,
  loadOlder: NOOP,
  loadNewer: NOOP,
  retry: NOOP,
};
