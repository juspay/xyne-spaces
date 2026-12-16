import type { ChatUnreadPlacement } from '@/src/features/chat/unread/unreadPlacement';

import type { OpenIntent } from '../intent/openIntent.types';
import type { OpenFailure } from '../types/openFailure';

/** Where the surface should land. Set at loading/placing entry; immutable until reanchor.
 * An unread open starts `pending`: the list is held until the data decides, once, between the
 * New messages divider (`divider`) and the newest message (the target becomes `tail`).
 */
export type LandingTarget =
  | { kind: 'tail' }
  | { kind: 'unread'; boundaryAt: number; placement: 'pending' | 'divider' }
  | { kind: 'anchor'; conversationId: string; messageId: string; createdAt: number };

export type OpenState =
  | { status: 'idle' }
  | { status: 'resolving'; intent: OpenIntent; startedAt: number }
  | { status: 'loading'; intent: OpenIntent; target: LandingTarget; startedAt: number }
  | {
      status: 'placing';
      intent: OpenIntent;
      target: LandingTarget;
      startedAt: number;
    }
  | {
      status: 'ready';
      intent: OpenIntent;
      target: LandingTarget;
    }
  | { status: 'error'; intent: OpenIntent | null; failure: OpenFailure };

export type DataFacts = {
  hasPaintableRows: boolean;
  containsTarget: boolean;
  liveIsAuthoritative: boolean;
  expansionExhausted: boolean;
  /** Live query finished. An empty finished window is a real chat, not a miss. */
  isInitialLoadComplete: boolean;
  /** Live subscribe failed. The reducer turns this into an error, not a hang. */
  liveLoadFailed: boolean;
  /** Where an unread open lands; read only while its target is still `pending`. */
  unreadPlacement: ChatUnreadPlacement;
};

/** Placement facts reported by the list. User ownership is `userTookOwnership`. */
export type ListMetrics = {
  targetPlaced: boolean;
};

export const IDLE_STATE: OpenState = { status: 'idle' };

export const EMPTY_FACTS: DataFacts = {
  hasPaintableRows: false,
  containsTarget: false,
  liveIsAuthoritative: false,
  expansionExhausted: false,
  isInitialLoadComplete: false,
  liveLoadFailed: false,
  unreadPlacement: 'pending',
};

export const initFromIntent = (intent: OpenIntent, startedAt: number): OpenState => ({
  status: 'resolving',
  intent,
  startedAt,
});

export const stateIntentKey = (state: OpenState): string | null => {
  if (state.status === 'idle') {
    return null;
  }
  return state.intent?.intentKey ?? null;
};
