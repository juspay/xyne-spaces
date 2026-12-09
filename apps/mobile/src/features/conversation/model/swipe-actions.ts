import {
  SWIPE_ASK_AI_THRESHOLD,
  SWIPE_CENTRE_MAX_HEIGHT,
  SWIPE_REPLY_THRESHOLD,
  SWIPE_RUBBER_BAND_FACTOR,
  SWIPE_RUBBER_BAND_MAX,
} from '../constants/message-rows';

/**
 * iOS's rubber band: past an edge a drag moves less the further it goes, and
 * never more than `limit`. `offset` is how far past the edge the finger is.
 */
export function rubberBand(offset: number, limit: number, coefficient: number): number {
  'worklet';
  if (offset <= 0 || limit <= 0) return 0;
  return (1 - 1 / ((offset * coefficient) / limit + 1)) * limit;
}

/** The hold-menu actions a swipe runs, by their `MessageAction` ids. */
export type SwipeActionId = 'reply-in-thread' | 'ask-ai';

export type SwipeDirections = Readonly<{ reply: boolean; askAI: boolean }>;

export type SwipeRowFacts = Readonly<{
  /** The conversation lets the user act on messages (joined, not a channel preview). */
  canAct: boolean;
  /** Not yet sent, or failed: no thread or message to ask about exists. */
  isPending: boolean;
  isDeleted: boolean;
  /**
   * A thread reply also sent to the conversation: the hold menu offers no reply on it, as its
   * thread is the parent's.
   */
  isShownInChannel: boolean;
}>;

/**
 * Which ways a row may be swiped, following the hold menu: nothing in a conversation
 * the user cannot act in or an unsent message, no reply on a thread reply, no
 * Ask AI on a deleted message.
 */
export function swipeDirections(facts: SwipeRowFacts): SwipeDirections {
  const open = facts.canAct && !facts.isPending;
  return {
    reply: open && !facts.isShownInChannel,
    askAI: open && !facts.isDeleted,
  };
}

/**
 * The distance a row moves for a finger that has moved `distance`: one to one
 * up to `threshold`, then the edge rubber band, which starts at the band
 * factor and approaches the band cap without reaching it.
 */
export function swipeRubberBand(distance: number, threshold: number): number {
  'worklet';
  if (distance <= threshold) return distance;
  return (
    threshold + rubberBand(distance - threshold, SWIPE_RUBBER_BAND_MAX, SWIPE_RUBBER_BAND_FACTOR)
  );
}

/** The row's offset for a drag: positive to reply, negative to ask; a closed way does not move. */
export function swipeOffset(translationX: number, directions: SwipeDirections): number {
  'worklet';
  if (translationX > 0) {
    return directions.reply ? swipeRubberBand(translationX, SWIPE_REPLY_THRESHOLD) : 0;
  }
  if (translationX < 0) {
    return directions.askAI ? -swipeRubberBand(-translationX, SWIPE_ASK_AI_THRESHOLD) : 0;
  }
  return 0;
}

/** How far toward its threshold the row has uncovered an action, 0 to 1. */
export function swipeReveal(offset: number, action: SwipeActionId): number {
  'worklet';
  const distance = action === 'reply-in-thread' ? offset : -offset;
  const threshold = action === 'reply-in-thread' ? SWIPE_REPLY_THRESHOLD : SWIPE_ASK_AI_THRESHOLD;
  return Math.min(1, Math.max(0, distance / threshold));
}

/** The action a release at `offset` runs, if the row is past a threshold. */
export function swipeCommitAction(offset: number): SwipeActionId | null {
  'worklet';
  if (offset >= SWIPE_REPLY_THRESHOLD) return 'reply-in-thread';
  if (offset <= -SWIPE_ASK_AI_THRESHOLD) return 'ask-ai';
  return null;
}

/**
 * Top of an affordance of `size` in a row `rowHeight` tall: centred on the row
 * (as the swipe designs draw it), or on its top
 * `SWIPE_CENTRE_MAX_HEIGHT` when the row is taller, so it stays by the words.
 */
export function swipeAffordanceTop(rowHeight: number, size: number): number {
  'worklet';
  return (Math.min(rowHeight, SWIPE_CENTRE_MAX_HEIGHT) - size) / 2;
}
